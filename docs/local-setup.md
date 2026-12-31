# Local setup

This guide takes a computer from nothing to the running app with demo data, without Docker:
PostgreSQL, Node and pnpm are installed directly on the machine. The commands are for a Mac
(Apple Silicon, for example a MacBook Air M-series) using the Terminal app.

Setup this guide was written for:

| Tool       | Version on the machine                    | What the project expects                    |
| ---------- | ----------------------------------------- | ------------------------------------------- |
| macOS      | current                                   | any recent version                          |
| Node.js    | 26.x                                      | 22.12 or newer (`package.json` `engines`)   |
| pnpm       | pinned in `package.json` (via Corepack)   | the pinned version                          |
| PostgreSQL | 19, from the PostgreSQL website installer | 16 in Docker and production; 19 works local |

> **Why the versions matter.** Production and the Docker setup use Node 24 and PostgreSQL 16.
> Newer versions locally are fine for running and developing. One thing to know: a database
> backup made on PostgreSQL 19 cannot be restored into PostgreSQL 16 (backups only move to the
> same or a newer version). Demo data does not need moving — `pnpm db:seed` recreates it
> anywhere.

Every command below is typed into the **Terminal** app (Cmd + Space → "Terminal"). Do the steps
in order.

---

## Step 1 — Install Git (Apple developer tools)

```bash
xcode-select --install
```

"Already installed" is fine. Check:

```bash
git --version
```

## Step 2 — Set your Git identity

Use your **personal** GitHub name and email:

```bash
git config --global user.name "<your GitHub username>"
```

```bash
git config --global user.email "<your personal email>"
```

## Step 3 — Check Node and install pnpm

```bash
node -v
```

Node 25 and newer no longer include **Corepack** (the tool that installs the exact pnpm version
pinned in `package.json`), so add it once:

```bash
npm install -g corepack
```

On a permission error, run `sudo npm install -g corepack` and type your Mac password. Then:

```bash
corepack enable
```

```bash
pnpm -v
```

## Step 4 — Put the PostgreSQL commands on your PATH

The installer from postgresql.org puts PostgreSQL in `/Library/PostgreSQL/19` but does not add
its commands to the Terminal. Add them:

```bash
echo 'export PATH="/Library/PostgreSQL/19/bin:$PATH"' >> ~/.zshrc
```

```bash
source ~/.zshrc
```

```bash
psql --version
```

Expected: `psql (PostgreSQL) 19.x`.

## Step 5 — Check PostgreSQL is running

The installer starts PostgreSQL automatically with the Mac.

```bash
pg_isready
```

Expected: `localhost:5432 - accepting connections`. If it shows another port, use that number
wherever 5432 appears below (and add `-p <port>` to the `createuser`, `createdb` and `psql`
commands).

## Step 6 — Create the app's database user

The app uses its **own** limited user, never the `postgres` admin user. It asks **twice** for the
new `wms` password (choose one and remember it), then **once** for the `postgres` admin password
you chose during install:

```bash
createuser -U postgres --pwprompt wms
```

## Step 7 — Create the database, owned by `wms`

```bash
createdb -U postgres -O wms wms_dev
```

`-O wms` matters: since PostgreSQL 15 only the database **owner** may create tables by default,
and the migrations create the tables as `wms`. Test the login (asks for the `wms` password):

```bash
psql -h localhost -U wms -d wms_dev -c "show server_version;"
```

That is everything created by hand — the migrations need no extensions, schemas or extra roles.

> **Prefer clicking?** The installer also added **pgAdmin 4**. Under Servers → PostgreSQL 19:
> Login/Group Roles → Create → name `wms`, a password (Definition tab), **Can login?** on
> (Privileges tab). Then Databases → Create → `wms_dev`, **Owner: `wms`**.

## Step 8 — Clone the project

```bash
mkdir -p ~/Projects
```

```bash
cd ~/Projects
```

```bash
git clone https://github.com/harshitsingh0407/Warehouse-Management-System.git
```

The repository is private: give your GitHub username and, as the password, a **personal access
token** (typed characters do not show — that is normal). Keep the project out of iCloud-synced
folders (Desktop / Documents), which slow down and lock `node_modules`.

```bash
cd Warehouse-Management-System
```

## Step 9 — Install the project's packages

```bash
pnpm install
```

If Corepack asks to download the pinned pnpm version, answer `Y`.

## Step 10 — Create the API settings file

```bash
cp apps/api/.env.example apps/api/.env
```

Make a random secret for signing logins and copy the output:

```bash
openssl rand -hex 32
```

Open the file:

```bash
open -e apps/api/.env
```

Set these three lines, leave the rest as it is, save with Cmd + S:

```
DATABASE_URL=postgres://wms:YOUR_WMS_PASSWORD@localhost:5432/wms_dev
JWT_ACCESS_SECRET=<the openssl output>
SEED_USER_PASSWORD=<demo password for every demo user, 12+ characters>
```

- `YOUR_WMS_PASSWORD` is the password from Step 6. Avoid `@`, `/`, `#` and `:` in it — they
  break the address.
- If TextEdit turns quotes or dashes into "smart" ones, edit with `nano apps/api/.env` instead
  (Ctrl + O to save, Ctrl + X to exit).
- `apps/api/.env` is git-ignored: it never goes to GitHub. Never paste its values anywhere.

## Step 11 — Create the tables

```bash
pnpm db:migrate
```

## Step 12 — Load the demo data

```bash
pnpm db:seed
```

Expected: it ends with **"seed complete"** and lists the four demo users. Running it again is
safe — it adds only what is missing.

## Step 13 — Start the app

```bash
pnpm dev
```

This starts the API (port 3000) and the website (port 5173) together. Leave the window open.

## Step 14 — Open it and sign in

Open **http://localhost:5173**.

| User                        | Role                  |
| --------------------------- | --------------------- |
| `admin@acme.example.com`    | Admin — everything    |
| `manager@acme.example.com`  | Manager               |
| `operator@acme.example.com` | Operator — floor work |
| `viewer@acme.example.com`   | Viewer — read-only    |

Password: your `SEED_USER_PASSWORD`.

## Step 15 — Quick check

- **Dashboard** shows KPI tiles and charts (two weeks of demo history).
- **Inbound** lists **ASN-1001** (10 × Cordless Drill 18V).
- **Outbound** lists **SO-5001**.
- **Status** shows the API and database healthy.

---

## Every day after that

```bash
cd ~/Projects/Warehouse-Management-System
```

```bash
pnpm dev
```

| What                                 | Command                                                 |
| ------------------------------------ | ------------------------------------------------------- |
| Stop the app                         | Ctrl + C in the `pnpm dev` window                       |
| Fresh demo data (deletes everything) | `pnpm db:reset`                                         |
| Get the latest code                  | `git pull`, then `pnpm install`, then `pnpm db:migrate` |
| Run the checks (lint, types)         | `pnpm lint` and `pnpm typecheck`                        |

For the database tests (`pnpm test`), create a second, disposable database the same way:
`createdb -U postgres -O wms wms_test`.

## Onboard a new organization (a new client)

The demo organization (ACME) comes from `pnpm db:seed`. A real client gets its **own**
organization, created by you from the Terminal. Their data is kept apart from ACME's and from every
other client's. (Background: [ADR-0032](adr/0032-org-onboarding-temporary-passwords-and-member-management.md).)

**1. Create the organization and its first admin:**

```bash
pnpm org:create --code BLINKIT --name "Blinkit Raebareli" --admin-email admin@blinkit.example --admin-name "Ravi Admin"
```

- `--code`: what people type at sign-in when they belong to several organizations: 2–32 of
  `A–Z 0–9 - _`.
- `--admin-email` must not be registered yet (emails are unique across the whole system).

The command prints a box with a **temporary password, shown only once**. Copy it.

**2. Give the admin their sign-in details privately** (in person, phone, or a direct message, not
a group chat): the URL, their email and the temporary password.

**3. The admin signs in.** The app shows only **"Set your new password"**; after that, the app
opens. The organization is empty: the admin sets up warehouses, locations, items and partners.

**4. The admin adds their team:** **Members → Add member** (name, email, role). Each new member
gets a temporary password shown once to the admin, who shares it the same way. Each member sets
their own password at first sign-in. The admin can later change roles, reset passwords and
deactivate members on the same page.

**If the only admin forgets their password** (break-glass, emergency only):

```bash
pnpm org:reset-admin --org BLINKIT --email admin@blinkit.example
```

It prints a new temporary password once, signs the admin out everywhere, and records the reset in
that organization's audit log. Tip for clients: keep **two** admins so this is never needed.

`--help` on either command shows the options. On a deployed server use `pnpm org:create:prod` /
`pnpm org:reset-admin:prod` (from `apps/api`, after `pnpm build`).

## If something fails

| Error                                    | Fix                                                                        |
| ---------------------------------------- | -------------------------------------------------------------------------- |
| `command not found: psql` / `createuser` | Redo Step 4, then open a new Terminal window.                              |
| `command not found: corepack`            | Redo Step 3 (`npm install -g corepack`).                                   |
| `password authentication failed`         | The password in `DATABASE_URL` does not match Step 6.                      |
| `ECONNREFUSED` on port 5432              | PostgreSQL is not running — restart the Mac or check it in pgAdmin.        |
| `JWT_ACCESS_SECRET` error on start       | Fix it in `apps/api/.env`: at least 32 characters (Step 10).               |
| `SEED_USER_PASSWORD must be set`         | Add it to `apps/api/.env`: at least 12 characters.                         |
| Port 3000 or 5173 already in use         | `lsof -nP -iTCP:3000 -sTCP:LISTEN` shows which program holds it; close it. |
| Cannot sign in                           | Run `pnpm db:seed` again and use the exact `SEED_USER_PASSWORD`.           |
| `org:create` says "already registered"   | That email has an account already; use another email for the new admin.    |

## Optional — PostgreSQL 16 next to 19

To match production exactly, run the **PostgreSQL 16** installer from the same website. It sees
that 5432 is taken and suggests **5433**, so both keep running. Create `wms` and `wms_dev` on it
(add `-p 5433` to the commands in Steps 6–7, using `/Library/PostgreSQL/16/bin/...`) and put
`localhost:5433` in `DATABASE_URL`. No need to uninstall 19.

## Related

- [README](../README.md) — project overview
- [Phase 2 build log](build-log/phase-02.md#6-how-to-run--verify) — what each `.env` setting
  means
- Docker setup: `docker-compose.yml` at the project root (its header comment shows the commands)
