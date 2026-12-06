# StudyMate v2 — Beginner's Step-by-Step Oracle Cloud Free Deployment Guide

This guide walks you through putting **StudyMate v2** online for **\$0/month** on an **Oracle Cloud Infrastructure (OCI) Always Free** server so anyone in the world can open your website and use it.

Everything is explained from scratch—no prior server, Linux, or Docker experience required.

---

## How the Pieces Fit Together

When deployed, your Oracle server will run 5 containers automatically using [`docker-compose.yml`](docker-compose.yml):

1. **Caddy (`caddy`)**: The front door on ports `80` (HTTP) and `443` (HTTPS). It sends web page traffic to Next.js and `/api/*` + `/health` traffic to FastAPI.
2. **Frontend (`frontend`)**: Your Next.js website on internal port `3000`.
3. **Backend (`backend`)**: Your FastAPI + Docling + LanceDB + FlashRank server on internal port `8000`.
4. **Ollama (`ollama`)**: Runs local AI models (`nomic-embed-text` + `gemma3:1b` or `llama3.1:8b`).
5. **Ollama Init (`ollama-init`)**: One-time helper container that downloads the AI models when you start the stack, then exits.

Every visitor gets their own private browser workspace automatically (no login system needed), and your data is saved inside the `./data` folder and Docker `ollama_data` volume.

---

## Before You Start: What You Need

1. **A GitHub account** (free at https://github.com) to transfer your code cleanly from Windows to the Oracle server.
2. **An Oracle Cloud account** (free tier at https://www.oracle.com/cloud/free/).
   - **About the card check:** Oracle asks for a debit/credit card during signup for identity verification (you may see a temporary \$1 verification hold that gets refunded). As long as you only pick resources labeled **"Always Free-eligible"**, Oracle charges **\$0/month**.
3. *(Optional, for free HTTPS padlock)* **A free DuckDNS account** (https://www.duckdns.org) so you get a free address like `https://my-studymate.duckdns.org` instead of a raw IP address like `http://140.238.x.x`.

---

## Step 1: Push Your Code from Windows to GitHub

Your code is currently on your Windows computer in `c:\Users\manis\Desktop\studym1`. Let's upload it to a GitHub repository so your cloud server can download it in one command.

> Don't worry—your [`.gitignore`](.gitignore) file is already set up so local `.venv/`, `node_modules/`, `.env`, and `data/` folders are **not** uploaded.

1. Go to https://github.com/new and create a new repository named `studymate-v2` (Private or Public—either works; **Public** is easiest because you won't need a GitHub token to clone it on the server). **Do not** check "Add a README file".
2. Open PowerShell in `c:\Users\manis\Desktop\studym1` and run:

```powershell
git init
git add .
git commit -m "StudyMate v2 ready for deployment"
git branch -M main
git remote add origin https://github.com/YOUR_GITHUB_USERNAME/studymate-v2.git
git push -u origin main
```

*(Replace `YOUR_GITHUB_USERNAME` with your GitHub username. If GitHub asks you to sign in, follow the browser sign-in popup.)*

---

## Step 2: Create Your Free Oracle Cloud Server (VM)

1. Log into the **Oracle Cloud Console** (https://cloud.oracle.com).
2. Open the top-left hamburger menu (`☰`) → **Compute** → **Instances** → click **Create Instance**.
3. Fill in the settings carefully—look for the **Always Free-eligible** badge:
   - **Name:** `studymate-server`
   - **Image and shape** → click **Edit**:
     - **Image:** Click **Change Image** → choose **Ubuntu** → **Canonical Ubuntu 24.04** (or **22.04**, make sure it's compatible with Ampere/ARM).
     - **Shape:** Click **Change Shape** → choose **Ampere** (`ARM64` processor) → **`VM.Standard.A1.Flex`** (*Always Free-eligible*).
     - **OCPU count:** Set to **`4`** (or `2` if `4` says out of capacity—see the capacity tip below).
     - **Memory (GB):** Set to **`24`** (or `12` if using `2` OCPUs). *(Note: Do NOT use the tiny `VM.Standard.E2.1.Micro` 1 GB AMD VM—1 GB RAM is too small to build Next.js and run Ollama!)*
   - **Networking:** Keep defaults (`Create new virtual cloud network` and `Assign a public IPv4 address` checked).
   - **Add SSH keys:**
     - Select **Generate a key pair for me**.
     - Click **Save Private Key** (it downloads a `.key` file like `ssh-key-2026-xx-xx.key`). **Keep this file safe**—it is the password to log into your server! Move it to `C:\Users\YOUR_NAME\.ssh\oracle_studymate.key`.
   - **Boot volume:** Leave default (~47–50 GB is fine; you can optionally set **100 GB** so you have plenty of space for Docker images, Ollama models, and uploaded PDFs—up to 200 GB total is Always Free).
4. Click **Create**. Wait 1–2 minutes until the instance status turns green (**RUNNING**) and note down its **Public IPv4 Address** (for example: `129.154.123.45`).

> [!TIP]
> **If Oracle says "Out of host capacity" for `VM.Standard.A1.Flex`:**
> Oracle's free Ampere ARM capacity is popular in some regions. Try switching the **Availability Domain** (AD-1 / AD-2 / AD-3 in the Placement section), or try **`2 OCPUs + 12 GB RAM`** (still plenty for StudyMate with `CHAT_MODEL=gemma3:1b`!).

---

## Step 3: Open Website Ports (`80` and `443`) in Oracle Cloud

By default, Oracle blocks incoming website traffic (`HTTP` port `80` and `HTTPS` port `443`). Let's open them in Oracle's firewall:

1. On your Instance page in the Oracle Console, under **Instance details** → **Primary VNIC** → click the **Subnet** link (e.g., `subnet-...`).
2. Click the **Default Security List for vcn-...** link.
3. Click **Add Ingress Rules** and add **two rules**:
   - **Rule 1 (HTTP):**
     - Source CIDR: `0.0.0.0/0`
     - IP Protocol: `TCP`
     - Destination Port Range: `80`
   - **Rule 2 (HTTPS):**
     - Source CIDR: `0.0.0.0/0`
     - IP Protocol: `TCP`
     - Destination Port Range: `443`
4. Click **Add Ingress Rules**.

*(Keep **Port `22`** already in that list—that is what allows you to SSH into your server!)*

---

## Step 4: *(Optional)* Get a Free Domain for Automatic HTTPS

You have two choices for your website URL:
- **Simple HTTP (No domain needed):** Visit `http://YOUR_SERVER_IP` directly. Everything works, just without a browser padlock (`https://`).
- **Free Domain + Automatic HTTPS Padlock (Recommended):**
  1. Go to https://www.duckdns.org and sign in with GitHub or Google.
  2. Type a subdomain name you like (e.g., `studymate-demo`) and click **add domain** → your domain becomes `studymate-demo.duckdns.org`.
  3. Paste your Oracle VM's **Public IPv4 Address** into the `current ip` box and click **update ip**.

---

## Step 5: Connect to Your Server from Windows (SSH)

1. Open **PowerShell** on your Windows PC.
2. Connect using your saved private key (replace the key path and `YOUR_SERVER_IP`):

```powershell
ssh -i "$HOME\.ssh\oracle_studymate.key" ubuntu@YOUR_SERVER_IP
```

3. When it asks `Are you sure you want to continue connecting (yes/no/[fingerprint])?`, type `yes` and press Enter.

You are now inside your Linux cloud server (`ubuntu@studymate-server:~$`)!

> **If Windows complains "Permissions for key are too open":**
> Run these 3 lines in PowerShell, then retry `ssh`:
> ```powershell
> icacls "$HOME\.ssh\oracle_studymate.key" /inheritance:r
> icacls "$HOME\.ssh\oracle_studymate.key" /grant:r "$($env:USERNAME):(R)"
> ```

---

## Step 6: Prepare the Ubuntu Server (Firewall + Swap + Docker)

Run the following blocks one at a time inside your **SSH terminal** on the Ubuntu server.

### 6A. Open ports `80` and `443` inside Ubuntu's built-in `iptables` firewall
*(Important Oracle-specific step: Oracle's Ubuntu images block ports `80` and `443` internally even after Step 3!)*

```bash
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo netfilter-persistent save
```

*(If `netfilter-persistent` isn't installed yet, run `sudo apt-get update && sudo apt-get install -y iptables-persistent && sudo netfilter-persistent save`.)*

### 6B. Install Git, Docker, and Docker Compose

```bash
sudo apt-get update
sudo apt-get install -y git curl ca-certificates
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER
newgrp docker
```

Verify Docker works:

```bash
docker --version
docker compose version
```

---

## Step 7: Download & Configure StudyMate v2 on the Server

### 7A. Clone your repository

```bash
git clone https://github.com/YOUR_GITHUB_USERNAME/studymate-v2.git
cd studymate-v2
```

*(If your repo is Private, create a read-only Personal Access Token on GitHub and use that as your password when `git clone` prompts you.)*

### 7B. Create your `.env` settings file

```bash
cp .env.example .env
nano .env
```

Edit `.env` inside `nano` based on your setup:

**If using a free DuckDNS domain (HTTPS):**
```env
SITE_ADDRESS=studymate-demo.duckdns.org
CHAT_MODEL=gemma3:1b
EMBED_MODEL=nomic-embed-text
OLLAMA_NUM_CTX=16384
MAX_UPLOAD_SIZE_MB=100
CORS_ORIGINS=["https://studymate-demo.duckdns.org"]
```

**OR if using your raw Public IP (HTTP):**
```env
SITE_ADDRESS=:80
CHAT_MODEL=gemma3:1b
EMBED_MODEL=nomic-embed-text
OLLAMA_NUM_CTX=16384
MAX_UPLOAD_SIZE_MB=100
CORS_ORIGINS=["http://YOUR_SERVER_IP"]
```

> [!TIP]
> **Which `CHAT_MODEL` should I pick on Oracle Free Tier?**
> - **`CHAT_MODEL=gemma3:1b` (Recommended on free CPU VM):** ~800 MB download, loads fast, and answers/summarizes **4–6x faster** without a GPU.
> - **`CHAT_MODEL=llama3.1:8b`:** ~4.7 GB download, smarter reasoning, best if you allocated **24 GB RAM / 4 OCPUs**, though CPU replies will take longer (~30–60s).

To save and exit `nano`: press **`Ctrl + O`**, press **`Enter`**, then press **`Ctrl + X`**.

---

## Step 8: Launch StudyMate v2!

Run this single command inside `~/studymate-v2`:

```bash
docker compose up -d --build
```

What happens now:
- First build takes **5–10 minutes** (builds the Python backend with Docling/LanceDB/FlashRank, compiles the Next.js frontend, and pulls Caddy + Ollama).
- After containers start, `ollama-init` downloads `nomic-embed-text` and your chosen `CHAT_MODEL` in the background.

### Watch startup progress (optional)

Check container status:
```bash
docker compose ps
```

Watch model download progress (`ollama-init`)—press `Ctrl + C` anytime to stop viewing logs:
```bash
docker compose logs -f ollama-init
```

Once `ollama-init` finishes (`Exited (0)`), check backend + frontend logs:
```bash
docker compose logs --tail 30 backend caddy
```

---

## Step 9: Open Your Live Public Website!

Open your browser from any phone or laptop and visit:
- **With DuckDNS:** `https://studymate-demo.duckdns.org`
- **With IP only:** `http://YOUR_SERVER_IP`

Wait for the top-right pill to show **Ollama Connected** (green). Create a notebook, upload a PDF, and try **Chat**, **Summary**, **Flashcards**, and **Quiz**!

---

## Everyday Maintenance Commands (Cheat Sheet)

Run these anytime after SSHing into `~/studymate-v2`:

| What you want to do | Command |
| :--- | :--- |
| Check running containers | `docker compose ps` |
| View live backend logs | `docker compose logs -f backend` |
| Restart everything | `docker compose restart` |
| Update website after pushing new code to GitHub | `git pull && docker compose up -d --build` |
| Switch model in `.env` (e.g., to `llama3.1:8b`) | Edit `.env`, then `docker compose up -d` |
| Stop everything (keeps uploaded PDFs & DB) | `docker compose down` |
| Check remaining disk space | `df -h` |

---

## Quick Troubleshooting

1. **Browser shows "Site can't be reached" / Connection timed out:**
   - Re-check **Step 3** (Oracle Console VCN Ingress Rules for `80` and `443`) AND **Step 6A** (`iptables` rules inside Ubuntu). Missing Step 6A is the #1 issue on Oracle Ubuntu!
2. **Top-right badge says "Ollama Offline" right after starting:**
   - `ollama-init` is probably still downloading your model. Run `docker compose logs -f ollama-init` and wait until it finishes.
3. **DuckDNS HTTPS certificate fails on first visit:**
   - Make sure DuckDNS `current ip` matches your VM's exact Public IP, wait 2–3 minutes for DNS to propagate, then run `docker compose restart caddy`.
4. **Slow answers on CPU:**
   - Verify `CHAT_MODEL=gemma3:1b` is set in `.env` and run `docker compose up -d` to apply it.
