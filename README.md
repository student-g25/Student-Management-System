# Student Management System

[Open CampusDesk](https://campusdesk-gold.vercel.app)

CampusDesk keeps student records in PostgreSQL. The browser app and its same-origin API bridge run on Vercel. The C17 API and database run on Render. Signed-in administrators can manage the directory, search and filter it, and export CSV or import and export CampusDesk JSON backups.

## C data structures and algorithms

| Website operation | C implementation |
| --- | --- |
| Search the directory | The browser submits the search text to the C API. Knuth–Morris–Pratt builds one prefix table and scans each student's name, ID, email, phone and address. Case conversion uses Unicode rules. For a query of length *m* and *n* bytes of field text, matching takes O(m + n) time. |
| Import a JSON backup | Each validated record occupies one element in an array of `Student` structures. Merge sort orders the array by normalised ID in O(k log k) comparisons with O(k) auxiliary space for *k* students. A linear pass detects repeated IDs. The API then merges the entire file with one SQL statement. |
| Add, edit and delete | C validates the fields and uses parameterised libpq queries. A primary key enforces unique student IDs. Updates and deletes match the record revision to prevent a stale form from overwriting a newer change. |

Run `make test` to check search matches, Unicode IDs, sort order and duplicate rejection.

The algorithms and student model are in [backend/students.c](backend/students.c), HTTP and sessions in [backend/server.c](backend/server.c), and persistence in [backend/database.c](backend/database.c). The browser interface uses HTML, CSS and JavaScript. It applies department and semester filters to search results and handles file selection and downloads.

## Local development

Install a C compiler, Make, pkg-config and PostgreSQL. On Debian or Ubuntu, the development libraries are `libevent-dev libjansson-dev libicu-dev libpq-dev libssl-dev`. Start PostgreSQL and create a database accessible to your local account. From the repository root, run the following in Bash.

```sh
createdb campusdesk
make
export DATABASE_URL=postgresql:///campusdesk
read -rs -p 'Local administrator password: ' ADMIN_PASSWORD
export ADMIN_PASSWORD
./build/campusdesk
```

Enter a local administrator password of at least 16 characters. Open http://127.0.0.1:3000. The C process creates the required tables on startup and serves the frontend and API on the same origin during local development.

## Render

The existing Render web service uses its native Debian build environment. Its configured `npm ci` hook compiles the C executable and `npm start` launches it. All student API requests run in the C process. The production health endpoint is `/healthz`.

The service reads `DATABASE_URL`, `ADMIN_PASSWORD` and `CAMPUSDESK_PROXY_SECRET` from its environment. The C implementation uses the existing database schema, session cookies and backup format. The Blueprint uses free plans. A free Render PostgreSQL database expires after 30 days.

## Vercel

Import the same repository with these project settings:

| Setting | Value |
| --- | --- |
| Root Directory | `frontend` |
| Framework Preset | Other |
| Output Directory | `public` |

Set the following server-side environment variables before deploying:

| Variable | Value |
| --- | --- |
| `RENDER_API_URL` | The HTTPS origin of the Render API |
| `CAMPUSDESK_PROXY_SECRET` | The matching secret from the Render service |

Sign in on the Vercel site using the Render service's `ADMIN_PASSWORD`. Keep the database connection and administrator password in Render.

## Transfer existing records

In the original CampusDesk, open **Data & backups** and select **Export JSON** using the browser that contains your records. In the Vercel site, select **Choose JSON file** under **Data & backups**. CampusDesk updates matching student IDs and adds the remaining records.
