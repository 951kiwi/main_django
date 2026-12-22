# app_NAS — private file manager

## Features
- Existing Django login required for manager, upload, preview, download, delete, and editor pages.
- Per-user file lists and ownership checks.
- OneDrive-style folder browsing with breadcrumbs (`?folder=path`).
- File and folder upload by button or drag & drop, into the folder currently open. Relative paths are preserved.
- Uploads are sent in small batches (Django accepts at most 100 files per request by default), with progress and a list of failed files.
- Uploading to an existing path replaces that file. Empty folders can be deleted from the list.
- Authenticated PDF/image preview.
- Any file type can be stored. Only images and PDFs open in the browser; everything else is sent as a download or plain text.
- Folder tree, new folders, and renaming files and folders.
- In-browser XLSX editing with formula calculation (see below).
- Optional ONLYOFFICE Docs editor integration for DOCX/PPTX.

## Install / update
Run from the project directory:

```powershell
python manage.py migrate
python manage.py check
```

No change to `main/urls.py` is needed; the app is served at `/nas/`, and `/fileuploader/` redirects there. The Django app label is still `app_fileuploader` so existing tables and migrations keep working.

## Storage
Files are ordinary files under `FILEUPLOADER_ROOT/<username>/` (environment variable; default `nas/` in the project directory). The folder on disk is the only source of truth: files added, renamed or removed there, for example over Samba, appear in the browser immediately.

Keep this directory outside `MEDIA_ROOT`, because `/media/` is served without login. Renaming a user does not rename their folder.

Files uploaded before this change (the `DocumentFile` table) can be copied over with the command below. Nothing is overwritten and the originals are kept.

```powershell
python manage.py import_document_files
```

## Upload size
Files over 32 MiB are sent one at a time in 16 MiB pieces (`nas:upload_chunk`), so nginx's `client_max_body_size` and gunicorn's timeout do not limit them. A lost connection resumes from the last piece the server received. Pieces are kept in `FILEUPLOADER_ROOT/~uploads/` (outside every user's folder and the Samba share) and moved into place when complete; abandoned ones are removed after two days. The limit per file is the free space on the NAS (`FILEUPLOADER_MAX_FILE_BYTES`, 200 GiB by default). Smaller files are still sent in batches, up to `FILEUPLOADER_MAX_UPLOAD_BYTES` (100 MiB) per file.

Downloads and previews are handed to nginx when `FILEUPLOADER_ACCEL_PREFIX` is set (production: `/_nas_files/`), so large files are not cut off by gunicorn's timeout and can be resumed. nginx needs an internal location for it, and the `www-data` user must be able to read `FILEUPLOADER_ROOT`:

```nginx
location ^~ /_nas_files/ {
    internal;
    alias /srv/nas/;
}
```

## Excel editor
SheetJS (CDN) reads the values, `static/nas/js/formula.js` calculates formulas, and `static/nas/js/excel_editor.js` is the screen. `xlsx.py` sends colours, borders and sizes to the screen, and saves by replacing only the changed cells inside the stored file.

- About 160 functions are supported. New formulas that use an unsupported function are refused; unsupported formulas already in a file are kept with the value Excel last saved.
- Saving keeps formatting, charts, images, conditional formatting and everything else in the file. Charts, images and conditional formatting are not drawn on the screen.
- Column widths and row heights are changed by dragging the edges of the headers (double-click to fit). Sheets are tabs at the bottom, where empty sheets can be added.
- The toolbar covers undo/redo, fonts, colours, borders, alignment, merging, number formats, sums, sorting, and find/replace. Ranges can be copied, pasted and filled by dragging; formulas are shifted like in Excel.
- The screen cannot insert or delete rows and columns, rename or delete sheets, sort ranges containing formulas, or edit array formulas and table headers. Use Excel for those.
- If the file was saved elsewhere after it was opened, the editor asks, then writes only its own changed cells into the newer file. There is no real-time co-editing.

Formula tests need Node.js:

```powershell
node --test app_NAS/formula.test.cjs
```

## ONLYOFFICE
Set these environment variables (for example in the local .env, never commit secrets):
- `ONLYOFFICE_DOCUMENT_SERVER_URL`: browser-accessible Document Server URL, e.g. `http://localhost:8080`
- `ONLYOFFICE_PUBLIC_BASE_URL`: URL that the ONLYOFFICE server/container can use to reach Django

Important: the callback endpoint currently does not verify ONLYOFFICE JWT signatures. Keep the service on a trusted private network and do not expose it publicly until JWT validation and network restrictions are configured. Editing is disabled until these variables are set. Save callbacks require the Django server to be reachable from the Document Server, and the Document Server must be able to fetch the authenticated file content URL. For deployments where the Document Server cannot use the user's session cookie, use a short-lived signed file URL/token instead of exposing a public endpoint.

## Security notes
- File contents are not linked through `MEDIA_URL`.
- All file operations are restricted to the logged-in owner.
- The upload endpoint rejects path traversal and names Windows cannot open.
- Use HTTPS and a strong Django SECRET_KEY when accessing over a network.
