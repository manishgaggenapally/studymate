"""Docling-powered PDF parsing and hierarchical chunking with strict provenance metadata."""

from __future__ import annotations

import os
import re
import statistics
import threading
from dataclasses import dataclass
from pathlib import Path

from docling.backend.docling_parse_v4_backend import DoclingParseV4DocumentBackend
from docling.backend.pypdfium2_backend import PyPdfiumDocumentBackend
from docling.datamodel.base_models import InputFormat
from docling.datamodel.document import InputDocument
from docling.datamodel.pipeline_options import (
    AcceleratorOptions,
    PdfPipelineOptions,
    TableFormerMode,
    TableStructureOptions,
)
from docling.document_converter import DocumentConverter, PdfFormatOption
from docling_core.types.doc.items.table.table import TableItem
from docling_core.types.doc.items.text import SectionHeaderItem, TitleItem
from pydantic import BaseModel, Field

from app.config import settings

_CONVERTER_LOCK = threading.Lock()
_CONVERTERS: dict[bool, DocumentConverter] = {}

# Approximate token-to-word conversion for hierarchical chunking (~450 tokens ~= 340 words, ~64 tokens ~= 48 words)
_TOKENS_PER_WORD = 1.32
_SCANNED_CHARS_PER_PAGE_THRESHOLD = 60


class DocumentChunk(BaseModel):
    """Chunk with mandatory grounding and hierarchical provenance metadata."""

    notebook_id: int = Field(ge=1)
    document_id: int = Field(ge=1)
    doc_name: str = Field(min_length=1)
    page_number: int = Field(ge=1)
    section_title: str = Field(default="General")
    chunk_index: int = Field(ge=0)
    text: str = Field(min_length=1)


@dataclass(frozen=True)
class ParsedSegment:
    """Ordered layout element extracted from Docling before hierarchical chunking."""

    page_number: int
    section_title: str
    text: str
    is_table: bool = False


def get_docling_converter(do_ocr: bool = True) -> DocumentConverter:
    """Lazily initialize Docling DocumentConverter with fast table structure and multi-core options."""
    with _CONVERTER_LOCK:
        converter = _CONVERTERS.get(do_ocr)
        if converter is None:
            pipeline_options = PdfPipelineOptions(
                do_ocr=do_ocr,
                do_table_structure=True,
                table_structure_options=TableStructureOptions(mode=TableFormerMode.FAST),
                accelerator_options=AcceleratorOptions(num_threads=os.cpu_count() or 4),
                layout_batch_size=8,
                table_batch_size=8,
                generate_page_images=False,
                generate_picture_images=False,
            )
            converter = DocumentConverter(
                format_options={
                    InputFormat.PDF: PdfFormatOption(
                        pipeline_options=pipeline_options,
                        backend=PyPdfiumDocumentBackend,
                    ),
                }
            )
            _CONVERTERS[do_ocr] = converter
        return converter


def _clean_block_text(text: str, preserve_newlines: bool = False) -> str:
    if not text:
        return ""
    cleaned = re.sub(r"-\s*\r?\n\s*", "", text)
    if preserve_newlines:
        lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in cleaned.splitlines()]
        return "\n".join(ln for ln in lines if ln).strip()
    return re.sub(r"\s+", " ", cleaned).strip()


def _extract_fast_docling_segments(pdf_path: Path) -> tuple[list[ParsedSegment], int, int]:
    """Extract ordered layout lines & headings in ~0.3s using DoclingParseV4DocumentBackend."""
    indoc = InputDocument(
        path_or_stream=pdf_path,
        format=InputFormat.PDF,
        backend=DoclingParseV4DocumentBackend,
    )
    backend = indoc._backend
    if backend is None or not backend.is_valid():
        return [], 0, 0

    segments: list[ParsedSegment] = []
    current_section = "General"
    total_pages = 0
    total_chars = 0

    try:
        for page_idx, page in enumerate(backend.iter_pages(), start=1):
            total_pages = page_idx
            try:
                cells = [c for c in page.get_text_cells() if (c.text or "").strip()]
            finally:
                page.unload()

            if not cells:
                continue

            # Sort top-to-bottom, left-to-right; group into visual lines
            cells.sort(key=lambda c: (round(float(c.rect.r_y0) / 3.0), float(c.rect.r_x0)))
            heights = [
                max(1.0, abs(float(c.rect.r_y0) - float(c.rect.r_y2)))
                for c in cells
            ]
            median_height = statistics.median(heights) if heights else 10.0

            lines: list[tuple[float, float, str, bool]] = []
            for cell in cells:
                txt = re.sub(r"\s+", " ", cell.text).strip()
                if not txt:
                    continue
                y0 = float(cell.rect.r_y0)
                height = max(1.0, abs(float(cell.rect.r_y0) - float(cell.rect.r_y2)))
                is_bold = "bold" in str(getattr(cell, "font_name", "") or "").lower()
                is_heading_cell = height >= median_height * 1.18 or (is_bold and len(txt.split()) <= 10)
                if lines and abs(y0 - lines[-1][0]) <= 3.5:
                    prev_y, prev_h, prev_txt, prev_hd = lines[-1]
                    lines[-1] = (prev_y, max(prev_h, height), f"{prev_txt} {txt}", prev_hd and is_heading_cell)
                else:
                    lines.append((y0, height, txt, is_heading_cell))

            # Group consecutive body lines into paragraphs while emitting headings cleanly
            para_lines: list[str] = []
            prev_y: float | None = None
            prev_h = median_height

            def flush_para() -> None:
                nonlocal total_chars
                if not para_lines:
                    return
                para_text = _clean_block_text(" ".join(para_lines))
                para_lines.clear()
                if para_text:
                    total_chars += len(para_text)
                    segments.append(
                        ParsedSegment(
                            page_number=page_idx,
                            section_title=current_section,
                            text=para_text,
                            is_table=False,
                        )
                    )

            for y0, height, line_txt, is_heading_line in lines:
                words = line_txt.split()
                # Skip lone page-number footers/headers
                if len(words) == 1 and words[0].isdigit() and (y0 < 45 or y0 > 740):
                    continue
                is_section = (
                    is_heading_line
                    and 1 <= len(words) <= 12
                    and not line_txt.endswith(".")
                    and any(ch.isalpha() for ch in line_txt)
                )
                if is_section:
                    flush_para()
                    current_section = line_txt[:160]
                    total_chars += len(line_txt)
                    segments.append(
                        ParsedSegment(
                            page_number=page_idx,
                            section_title=current_section,
                            text=f"## {line_txt}",
                            is_table=False,
                        )
                    )
                    prev_y = y0
                    prev_h = height
                    continue

                if prev_y is not None and (y0 - prev_y) > max(16.0, prev_h * 1.55):
                    flush_para()

                para_lines.append(line_txt)
                prev_y = y0
                prev_h = height

            flush_para()
    finally:
        backend.unload()

    return segments, total_pages, total_chars


def extract_layout_segments(pdf_path: Path) -> tuple[list[ParsedSegment], int]:
    """Parse PDF locally using Docling fast digital backend, falling back to full Docling OCR/tables for scans."""
    mode = settings.PDF_PARSER_MODE
    if mode in ("auto", "fast"):
        try:
            fast_segments, fast_pages, fast_chars = _extract_fast_docling_segments(pdf_path)
            avg_chars = (fast_chars / fast_pages) if fast_pages > 0 else 0.0
            if mode == "fast" or (fast_segments and avg_chars >= _SCANNED_CHARS_PER_PAGE_THRESHOLD):
                return fast_segments, fast_pages
        except Exception:
            if mode == "fast":
                raise

    converter = get_docling_converter(do_ocr=True)
    result = converter.convert(str(pdf_path))
    doc = result.document

    segments: list[ParsedSegment] = []
    current_section = "General"
    max_page_seen = 1

    for item, _level in doc.iterate_items():
        prov_list = getattr(item, "prov", None) or []
        page_no = max(1, int(getattr(prov_list[0], "page_no", 1))) if prov_list else 1
        max_page_seen = max(max_page_seen, page_no)

        if isinstance(item, (TitleItem, SectionHeaderItem)):
            heading = _clean_block_text(getattr(item, "text", "") or "")
            if heading:
                current_section = heading[:160]
                segments.append(
                    ParsedSegment(
                        page_number=page_no,
                        section_title=current_section,
                        text=f"## {heading}",
                        is_table=False,
                    )
                )
            continue

        if isinstance(item, TableItem):
            try:
                table_md = item.export_to_markdown(doc=doc)
            except TypeError:
                table_md = item.export_to_markdown()
            cleaned_tbl = _clean_block_text(table_md, preserve_newlines=True)
            if cleaned_tbl:
                segments.append(
                    ParsedSegment(
                        page_number=page_no,
                        section_title=current_section,
                        text=cleaned_tbl,
                        is_table=True,
                    )
                )
            continue

        raw_text = getattr(item, "text", None)
        if raw_text:
            cleaned = _clean_block_text(str(raw_text))
            if cleaned:
                segments.append(
                    ParsedSegment(
                        page_number=page_no,
                        section_title=current_section,
                        text=cleaned,
                        is_table=False,
                    )
                )

    doc_pages = len(getattr(doc, "pages", {}) or {})
    total_pages = max(doc_pages, max_page_seen) if segments or doc_pages else 0
    return segments, total_pages


def _estimate_tokens(text: str) -> int:
    return max(1, int(round(len(text.split()) * _TOKENS_PER_WORD)))


def chunk_segments_hierarchically(
    segments: list[ParsedSegment],
    notebook_id: int,
    document_id: int,
    doc_name: str,
    target_tokens: int = settings.CHUNK_TARGET_TOKENS,
    overlap_tokens: int = settings.CHUNK_OVERLAP_TOKENS,
) -> list[DocumentChunk]:
    """Group layout segments into ~400-512 token chunks with ~64-token overlap within page/section boundaries."""
    if not segments:
        return []

    max_words = max(120, int(round(target_tokens / _TOKENS_PER_WORD)))
    overlap_words = max(16, min(int(round(overlap_tokens / _TOKENS_PER_WORD)), max_words // 2))

    # Group contiguous elements sharing (page_number, section_title)
    groups: list[tuple[int, str, list[ParsedSegment]]] = []
    for seg in segments:
        if groups and groups[-1][0] == seg.page_number and groups[-1][1] == seg.section_title:
            groups[-1][2].append(seg)
        else:
            groups.append((seg.page_number, seg.section_title, [seg]))

    chunks: list[DocumentChunk] = []
    chunk_idx = 0

    for page_no, section_title, group_segs in groups:
        buffer_parts: list[str] = []
        buffer_words = 0

        def flush_buffer() -> None:
            nonlocal chunk_idx, buffer_parts, buffer_words
            joined = "\n\n".join(buffer_parts).strip()
            if not joined:
                buffer_parts = []
                buffer_words = 0
                return
            chunks.append(
                DocumentChunk(
                    notebook_id=notebook_id,
                    document_id=document_id,
                    doc_name=doc_name,
                    page_number=page_no,
                    section_title=section_title,
                    chunk_index=chunk_idx,
                    text=joined,
                )
            )
            chunk_idx += 1
            tail_words = joined.split()[-overlap_words:]
            if tail_words and buffer_words >= max_words:
                buffer_parts = [" ".join(tail_words)]
                buffer_words = len(tail_words)
            else:
                buffer_parts = []
                buffer_words = 0

        for seg in group_segs:
            seg_words = seg.text.split()
            if not seg_words:
                continue

            # Split an individual oversized paragraph/segment cleanly with overlap
            if len(seg_words) > max_words:
                if buffer_parts:
                    flush_buffer()
                    buffer_parts = []
                    buffer_words = 0
                step = max(1, max_words - overlap_words)
                for start in range(0, len(seg_words), step):
                    slice_text = " ".join(seg_words[start : start + max_words])
                    chunks.append(
                        DocumentChunk(
                            notebook_id=notebook_id,
                            document_id=document_id,
                            doc_name=doc_name,
                            page_number=page_no,
                            section_title=section_title,
                            chunk_index=chunk_idx,
                            text=slice_text,
                        )
                    )
                    chunk_idx += 1
                    if start + max_words >= len(seg_words):
                        break
                continue

            if buffer_words > 0 and buffer_words + len(seg_words) > max_words:
                flush_buffer()

            buffer_parts.append(seg.text)
            buffer_words += len(seg_words)

        if buffer_parts:
            joined = "\n\n".join(buffer_parts).strip()
            if joined:
                chunks.append(
                    DocumentChunk(
                        notebook_id=notebook_id,
                        document_id=document_id,
                        doc_name=doc_name,
                        page_number=page_no,
                        section_title=section_title,
                        chunk_index=chunk_idx,
                        text=joined,
                    )
                )
                chunk_idx += 1

    return chunks


def parse_pdf_document(
    pdf_path: Path,
    notebook_id: int,
    document_id: int,
    doc_name: str,
) -> tuple[list[DocumentChunk], int]:
    """Parse a PDF with Docling and return hierarchical chunks + page count."""
    segments, total_pages = extract_layout_segments(pdf_path)
    chunks = chunk_segments_hierarchically(
        segments=segments,
        notebook_id=notebook_id,
        document_id=document_id,
        doc_name=doc_name,
    )
    return chunks, total_pages
