# Installation & Host Environment Setup Guide

## 1. Operating Environment

HPG is distributed as source code and is engineered to run directly as native host processes on standard Linux (Ubuntu, Debian, RHEL, CentOS) and Windows 10/11 environments.

Standard `npm install` works out-of-the-box across all workspace packages.

### Prerequisites

- **Node.js:** `>=24.22.1`, matching the `engines` field in the root `package.json` (`node -v`).
- **Database:** SQLite is initialized automatically. PostgreSQL support depends on the configured adapter and environment; SQLite is the default for the documented local setup.
- **Java/JDK (Optional, for Android APK build):** OpenJDK 17+

---

## 2. Zero-Config Quickstart (All Platforms)

HPG creates the configured SQLite database path, runs schema migrations, and seeds the default merchant when the services start. Copy `.env.example` to `.env` before starting and set stable secrets for a persistent deployment:

```bash
# From the project directory, install dependencies
npm install

# Configure local environment
cp .env.example .env

# Start services
npm start
# or for live development:
npm run dev
```

---

## 3. Linux (Ubuntu / Debian) Production Setup

```bash
# 1. Update system packages
sudo apt update && sudo apt upgrade -y

# 2. Install Node.js 24.22.1 or newer and npm
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt install -y nodejs

# 3. Download and unpack the project source archive
# Obtain the archive from your project distribution channel, then enter its folder
cd youpi-pg

# 4. Install dependencies
npm install

# 5. Configure environment
cp .env.example .env
nano .env

# 6. Start production cluster (SQLite auto-initializes on boot)
npm start
```

---

## 4. Windows 10 / 11 Setup

```powershell
# 1. Verify Node.js (>= v24.22.1 LTS)
node -v

# 2. Install dependencies
npm install

# 3. Configure environment
Copy-Item .env.example .env

# 4. Start services (Zero-config auto-initialization)
npm run dev
```

Open `http://localhost:8090` for the Control Center. The main local entry points are Merchant Admin
at `http://localhost:6001`, checkout at `http://localhost:7000`, and the API health endpoint at
`http://localhost:6100/health`. The individual merchant login is at `/merchant` on the admin host.
