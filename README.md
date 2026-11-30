# Student Management System

[Open CampusDesk](https://campusdesk-gold.vercel.app)

CampusDesk keeps student records in PostgreSQL. The browser app and its same-origin API bridge run on Vercel. The Node.js API and database run on Render. Signed-in administrators can manage the directory, search and filter it, and export CSV or import and export CampusDesk JSON backups.

## Local development

Install Node.js 24 and start a PostgreSQL server. From this repository:

```sh
npm ci
export DATABASE_URL=postgresql://localhost/campusdesk
read -rs ADMIN_PASSWORD
export ADMIN_PASSWORD
npm start
```

Enter a local administrator password of at least 16 characters at the prompt. Open http://127.0.0.1:3000. The server creates the required tables on startup and serves the frontend and API on the same origin during local development.

## Render

The root `render.yaml` defines a Node.js web service with PostgreSQL and the `/healthz` health check. It generates the administrator password and the secret used to authenticate the Vercel bridge. Find those values under the Render web service's **Environment** settings.

The Blueprint uses free plans. A free Render PostgreSQL database expires after 30 days. For longer use, upgrade the database or supply a durable PostgreSQL connection through `DATABASE_URL`.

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
