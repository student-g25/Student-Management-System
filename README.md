# Student Management System

CampusDesk is a C data structures and algorithms project for managing student records. The C17 backend handles student records, search, backups and administrator sessions. The browser interface runs on Vercel, and the C API and PostgreSQL run on Render.

**[Open the live CampusDesk demo](https://campusdesk-gold.vercel.app)**

## What CampusDesk does

- Add, view, edit and delete records with a student ID, name, department, semester, enrollment status and contact details.
- Search by name, student ID, email, phone or address. Filter the directory by department and semester.
- View enrollment totals by semester and student counts by department.
- Export the entire directory or the current search results as CSV. Export a complete backup as JSON and import it to add new records or update matching IDs.

## C data structures and algorithms

| Concept | Where the application uses it |
| --- | --- |
| Structures and arrays | Each record in a backup is validated into a `Student` structure. The import uses a dynamically allocated array of these structures. |
| Knuth–Morris–Pratt (KMP) search | The C API builds one prefix table for the search text and reuses it across student fields. Matching takes O(m + n) time for a pattern of length *m* and *n* bytes of searchable text. |
| Merge sort | The C API sorts backup records by normalized student ID in O(k log k) comparisons with O(k) auxiliary space for *k* records. A linear scan then detects adjacent duplicate IDs before PostgreSQL applies any changes. |

PostgreSQL enforces unique IDs. Edits and deletes check the record revision so a stale form cannot overwrite a newer change. The backend uses parameterized SQL through libpq.

| Source | Responsibility |
| --- | --- |
| [`backend/students.c`](backend/students.c) | Validation, ID normalization, KMP search and merge sort |
| [`backend/server.c`](backend/server.c) | HTTP routes, administrator sign-in and session handling |
| [`backend/database.c`](backend/database.c) | PostgreSQL queries and backup import |
| [`tests/students.c`](tests/students.c) | Tests for search, sort order and duplicate detection |
| [`frontend/public/`](frontend/public/) | HTML, CSS and JavaScript for the browser interface |
| [`frontend/api/bridge.mjs`](frontend/api/bridge.mjs) | Vercel endpoint that forwards browser requests to the C API |

## Run locally

These commands target Debian or Ubuntu. On Windows, run them in an Ubuntu WSL terminal.

```bash
sudo apt update
sudo apt install build-essential pkg-config postgresql libevent-dev libjansson-dev libicu-dev libpq-dev libssl-dev
sudo service postgresql start

git clone https://github.com/student-g25/Student-Management-System.git
cd Student-Management-System
```

If your local Linux user needs a PostgreSQL login, create it and a database it owns. Run these commands once per new local setup.

```bash
sudo -u postgres createuser "$USER"
sudo -u postgres createdb -O "$USER" campusdesk
```

Build and test the C code, then enter a local administrator password of at least 16 characters when prompted.

```bash
make
make test
export DATABASE_URL=postgresql:///campusdesk
read -rsp 'Local administrator password: ' ADMIN_PASSWORD
export ADMIN_PASSWORD
printf '\n'
./build/campusdesk
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000) and sign in with the password you entered. The executable creates the database tables on startup and serves the browser interface locally. The algorithm tests also run independently of PostgreSQL with `make test`.

## Deployment

**Render.** The [Blueprint](render.yaml) configures the web service, PostgreSQL and the `/healthz` endpoint. Render's `npm ci` build hook compiles the C executable, and `npm start` launches it. Configure `DATABASE_URL`, `ADMIN_PASSWORD` and `CAMPUSDESK_PROXY_SECRET` in Render. The Blueprint uses free plans. A free Render PostgreSQL database expires after 30 days.

**Vercel.** Set the root directory to `frontend`, the framework preset to **Other**, and the output directory to `public`. Set `RENDER_API_URL` to the Render API's HTTPS origin and `CAMPUSDESK_PROXY_SECRET` to the matching secret from Render. Sign in to the deployed site using the administrator password configured in Render.

## Transfer an existing backup

Open **Data & backups** in the copy of CampusDesk that contains your records and select **Export JSON**. In the destination copy, go to **Data & backups → Choose JSON file**, select the exported file and confirm the import. Matching student IDs are updated and new IDs are added. A backup file can contain up to 5,000 records and must fit within 4 MiB.
