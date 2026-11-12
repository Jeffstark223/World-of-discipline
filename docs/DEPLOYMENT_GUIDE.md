# Deploying the WOD website (beginner guide)

**What you will do:** put the code on GitHub → create a free Supabase project (the database and the place
uploaded photos live) → create a Render web service (the computer that runs the website) → create your
admin login → test.

Plan on **60–90 minutes** the first time. Go slowly and do the steps in order. Anything shown like `this`
is something you copy exactly. Anything in **bold** is a button or label you click.

> **Words you will see**
> - **GitHub** – a website that stores your code. Render reads your code from there.
> - **Supabase** – gives you a database (the website’s text: sermons, events, leaders…) and file storage (photos, audio).
> - **Render** – runs the website on the internet.
> - **Environment variable** – a private setting (like a password) typed into Render’s dashboard instead of being written in the code.

---

## Before you start: what to have ready
1. An email address you can access.
2. About 30 minutes of quiet. Keep a notepad (or a text file) open: you will copy some values into it.
3. **Git** installed on your computer (you already use it for this project, since the folder has a `.git` folder).
   Check by opening Terminal (Mac) / Command Prompt (Windows) and typing `git --version`.

---

## Part 1 — Put the updated project on GitHub

You already have a GitHub repository for this project (`World-of-discipline`). We will update it.

1. **Keep your old folder as a backup.** Rename your current `Church` folder to `Church-OLD`.
2. Unzip the new project zip. You get a new `Church` folder. It already contains the hidden `.git` folder, so it is still
   connected to your GitHub repository.
3. *(Optional)* If you want to carry your old local database across, copy your old `Church-OLD/data` folder into the new `Church` folder
   (see Part 7 to decide whether you need it).
4. Open Terminal / Command Prompt **inside the new `Church` folder**:
   - Mac: right-click the folder → **New Terminal at Folder**.
   - Windows: open the folder in File Explorer, click the address bar, type `cmd`, press Enter.
5. Type these three lines, pressing Enter after each:
   ```
   git add -A
   git commit -m "Move to Supabase and prepare for Render"
   git push
   ```
   You may be asked to sign in to GitHub. **What you should see:** a list of files being uploaded, ending without the word “error”.
6. Open your repository page on github.com and refresh. You should see the folders `server`, `public`, `admin`, `supabase`, `docs` and the file `render.yaml`.
   **Check that there is NO file called `.env` and no `node_modules` folder.** (There should not be; they are blocked on purpose.)

✅ **Part 1 done** when `supabase/schema.sql` is visible on GitHub.

---

## Part 2 — Create the Supabase project (database + file storage)

### 2.1 Sign up and create the project
1. Go to **https://supabase.com** → **Start your project** → sign up (GitHub sign-in is easiest).
2. Click **New project** (create an *organization* first if it asks; any name, choose **Free**).
3. Fill in:
   - **Name:** `wod-church`
   - **Database password:** click **Generate a password**, then **copy it into your notepad right now**. You cannot read it again later.
     *Important:* if you type your own, use **only letters and numbers** (no `@ # / ? %`). Special characters break the connection address.
   - **Region:** choose the closest to Ghana, for example **Central EU (Frankfurt)** (or a Europe / South Africa option if shown).
     Remember it: choose the matching region on Render.
4. Click **Create new project**. Wait 1–2 minutes until the dashboard appears.

### 2.2 Create the tables (run the SQL)
1. In the left menu click **SQL Editor** (icon looks like `>_`).
2. Click **New query** (or **+**).
3. On GitHub (or in your project folder) open `supabase/schema.sql`, select **everything** (Ctrl/Cmd + A), copy it.
4. Paste it into the Supabase editor, click **Run** (bottom right).
5. **What you should see:** “Success. No rows returned”.
   If you see red text, copy the message — it usually means part of the file was not pasted. Clear the editor and paste the whole file again.
6. Check: left menu → **Table Editor**. You should see tables such as `admins`, `sermons`, `events`, `leaders`, `gallery`…
   They are empty for now. That is correct: the website adds its starting content itself the first time it runs.

> The SQL is safe to run again; it never deletes anything.

### 2.3 Copy your three connection values (paste them in your notepad)

**(a) DATABASE_URL — the database address**
1. Click the green **Connect** button at the top of the project page.
2. Find the **Session pooler** option (it may be under a “Connection string” / “Method” selector). Choose **Session pooler**.
   > ⚠️ Do **not** use “Direct connection”. Render cannot reach it (it uses a network type Render doesn’t support) and the site will fail with an error like `ENETUNREACH` or `ENOTFOUND`.
3. Copy the **URI**. It looks like:
   `postgresql://postgres.abcdefghijklmnop:[YOUR-PASSWORD]@aws-0-eu-central-1.pooler.supabase.com:5432/postgres`
4. In your notepad, **replace `[YOUR-PASSWORD]` (including the square brackets) with the database password from step 2.1.**
   This finished address is your `DATABASE_URL`.

**(b) SUPABASE_URL — the project address**
It is `https://` + the part after `postgres.` in the line above (here `abcdefghijklmnop`) + `.supabase.co`. For the example above:
`https://abcdefghijklmnop.supabase.co`
(You can also see it at **Project Settings → Data API → Project URL**.)

**(c) SUPABASE_SERVICE_ROLE_KEY — the secret key (lets *the server* save photos)**
1. Left menu, bottom: **Project Settings** (gear) → **API Keys**.
2. On the **Publishable and secret API keys** tab, find **Secret keys**. Copy the key that starts with `sb_secret_…`
   (click **Create new API keys** first if the tab is empty).
   *Older projects:* if you only see a “Legacy API keys” tab, copy the **service_role** key instead (a very long text starting `eyJ`). Both work.
3. ⚠️ This key is **like a master password for your storage**. Never post it publicly, never put it in GitHub, never send it in chat.

✅ **Part 2 done** when your notepad has `DATABASE_URL`, `SUPABASE_URL` and the secret key.

*You do not need to create a storage bucket.* The website creates a public bucket called `wod-media` the first time it starts.

---

## Part 3 — Create the Render web service

### 3.1 Sign up and connect GitHub
1. Go to **https://render.com** → **Get Started** → **Sign in with GitHub** and allow access.
2. When asked which repositories Render may see, choose your `World-of-discipline` repository (or **All repositories**).

### 3.2 Create the service
1. Click **+ New** (top right) → **Web Service**.
2. Pick **Build and deploy from a Git repository** → choose your repository → **Connect**.
3. Fill in the form (labels can differ slightly; use the closest one):

   | Field | What to enter |
   |---|---|
   | **Name** | `wod-church` (this becomes part of your web address) |
   | **Language / Runtime** | **Node** |
   | **Region** | Match Supabase, e.g. **Frankfurt (EU Central)** |
   | **Branch** | `main` (or whatever your branch is called on GitHub) |
   | **Root Directory** | leave empty |
   | **Build Command** | `npm install` |
   | **Start Command** | `npm start` |
   | **Instance Type** | **Free** (you can upgrade later) |

### 3.3 Add the environment variables
Scroll to **Environment Variables** (or **Advanced**) and click **Add Environment Variable** for each row. Type the name exactly (capital letters, underscores), paste the value, no quotes, no spaces at the ends.

| Name | Value |
|---|---|
| `NODE_ENV` | `production` |
| `DATABASE_URL` | the full address from 2.3(a), with your real password in it |
| `SUPABASE_URL` | from 2.3(b) |
| `SUPABASE_SERVICE_ROLE_KEY` | the secret key from 2.3(c) |
| `SETUP_TOKEN` | a secret code **you invent**, e.g. `blue-lamp-rain-7391` (at least 12 characters). You will type it once in Part 4. |

### 3.4 Health check
Open **Advanced** and set **Health Check Path** to: `/api/health`
(If you don’t see it now, you can set it afterwards: service → **Settings** → **Health Check Path**.)

### 3.5 Deploy
1. Click **Create Web Service**. Render now builds and starts your site. Click the **Logs** tab and watch.
2. The first deploy takes **2–5 minutes**. **What you should see at the end of the log:**
   ```
   Database : Supabase PostgreSQL - connected
   Uploads  : Supabase Storage bucket "wod-media" (created)
   Seeded   : initial content copied from the existing WOD website
   WOD website : http://localhost:10000/
   ```
   and Render shows a green **Live**.
3. Your website address is shown at the top of the page, like `https://wod-church.onrender.com`. Open `https://wod-church.onrender.com/api/health` — you should see:
   `{"ok":true,"database":"up","storage":"supabase"}`

**If the deploy fails**, the log shows a box saying **WOD SERVER COULD NOT START** with a plain-English reason. See *Troubleshooting* at the bottom.

✅ **Part 3 done** when `/api/health` shows `"ok":true`.

---

## Part 4 — Create your administrator login

1. Open `https://YOUR-SITE.onrender.com/admin/` — it automatically takes you to a **setup** page (because no administrator exists yet).
2. Enter your name, email, a strong password (at least 10 characters, with letters and numbers; **write it down safely**), repeat it, and enter your **Setup code** (the `SETUP_TOKEN` you invented).
3. Click the button. **What you should see:** the dashboard.
4. *(Recommended)* In Render → **Environment**, delete `SETUP_TOKEN`. After the first admin exists the setup page is already closed forever; removing the variable is just tidiness.
5. Add colleagues in the dashboard under **Admins**.

---

## Part 5 — Make sure uploads are permanent (2 minutes)
1. In the dashboard open **Gallery → upload a photo**.
2. In Supabase left menu → **Storage** → bucket **wod-media**: your photo file is there (random-looking name).
3. Open the public **Gallery** page of your site: the photo shows. In Render, click **Manual Deploy → Deploy latest commit** to restart the site, then look again: the photo is **still there**. That proves uploads no longer disappear.

You can also run the built-in checker on your computer (needs Node.js installed): copy `.env.example` to `.env`, fill in the three values, then run
`npm install` and `npm run check:supabase`. It prints a ✓ or ✗ for every step.

---

## Part 6 — Test everything (checklist)
Tick each item. Replace the address with yours.

**Public site**
- [ ] Home page loads; hero video plays; no broken images.
- [ ] About, Sermons, Events, Ministries, Leadership, Gallery, Contact all open.
- [ ] **Leadership:** the group photo fills the top of the page with “Our Leadership” readable on it.
- [ ] On your phone: tap the ☰ button → the menu fades in, ☰ turns into ✕, tapping a link or the ✕ (or pressing Esc on a keyboard) closes it.
- [ ] Scroll down on a phone and on a computer: the navigation shrinks into a neat white pill.

**Admin**
- [ ] `/admin/` → sign in works; **Log out** works; going to `/admin/` after logging out asks you to sign in again.
- [ ] Add a **sermon**, then open the public Sermons page: it appears.
- [ ] Add an **event** with an image: it appears on Events with its image.
- [ ] Edit a **ministry** and a **leader**; add a **vision pillar** (Homepage section); upload a **gallery** image.
- [ ] Send a message through the **Contact** form, then see it under **Messages** in the dashboard.
- [ ] Dashboard → **Settings → Data and storage** shows “Permanent storage (Supabase)”.
- [ ] Click **Download data backup** and keep the file somewhere safe.

---

## Part 7 — Do I need to migrate my old data?

**Probably not.** I inspected your `data/wod.db`: it contained only the starting content the website creates by itself
(3 leaders, vision pillars, giving details, settings). It had **no administrators, sermons, events, gallery images, messages or uploaded files**.
The new site creates that same starting content automatically (that is the “Seeded” line in the log).

**If you have since added real content to a local copy** of the site, migrate it **before** or **right after** the first deploy:

1. On your computer, in the project folder, create `.env` (copy `.env.example`) and fill in `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`. Run `npm install` once.
2. Put your old `wod.db` at `data/wod.db` (or pass its path).
3. Preview (changes nothing): `npm run migrate:sqlite -- --dry-run`
4. Do it: `npm run migrate:sqlite`
   - It only **reads** your SQLite file; never changes or deletes it. All-or-nothing; verifies counts.
   - If the site already ran once and Supabase has its starting content, it refuses with “already contains data”. Re-run with `--replace` to overwrite it with your old data.
5. Move uploaded files: `npm run migrate:uploads` (uploads everything from `data/uploads` to Supabase Storage with the same file names).
   Old records that say `/uploads/abc.jpg` keep working: the site forwards them to Supabase. Optionally add `--rewrite-urls` to switch them to direct Supabase addresses.
6. Keep your old `wod.db` and `data/uploads` until you have checked the live site. Admins from the old database can sign in with their **old passwords**.

---

## Part 8 — Things to know about the free plans
- **Render Free sleeps** after ~15 minutes without visitors; the next visit takes about a minute to wake up. Upgrading the Render instance to a paid type removes this.
- **Supabase Free pauses** a project after about a week without activity. If the site shows errors after a quiet period, open Supabase → your project → **Restore project**. Regular visitors usually prevent this; a paid plan removes it.
- **Uploads on Supabase Free are limited to 50 MB per file** (and ~1 GB in total). That is why sermon audio/video uploads are capped at 50 MB by default. For longer recordings, upload to YouTube and paste the link in the sermon form.
- **Backups:** download a backup from **Settings → Data and storage** regularly (monthly is a good habit). The Free plan does not include automatic database backups.
- **Updating the site later:** change files, then `git add -A`, `git commit -m "what you changed"`, `git push`. Render redeploys by itself.

---

## Troubleshooting
Find the message in Render → **Logs** (it is inside the **WOD SERVER COULD NOT START** box):

| What you see | What it means / what to do |
|---|---|
| `DATABASE_URL is not set` | You forgot the variable, or the name is spelled differently. Render → **Environment**. |
| `Could not connect to the database: password authentication failed` | The password inside `DATABASE_URL` is wrong. Supabase → **Project Settings → Database → Reset database password** (letters and numbers only), update `DATABASE_URL`. |
| `ENOTFOUND` / `ENETUNREACH` / `getaddrinfo` | You used “Direct connection”. Use the **Session pooler** address (Part 2.3a). |
| `DATABASE_URL could not be read` | The password contains `@ # / ? %`. Reset it to letters and numbers only. |
| `The database tables do not exist yet … schema.sql` | Do Part 2.2 (run the SQL), then **Manual Deploy → Restart** in Render. |
| `SUPABASE_URL is not set` / `SUPABASE_SERVICE_ROLE_KEY is not set` | Add them in Render → **Environment**. |
| `Could not use the Supabase Storage bucket` | Wrong `SUPABASE_URL` or key. Re-copy them. Or create a **public** bucket named `wod-media` in Supabase → **Storage**. |
| Site says “The database is temporarily unavailable” | Supabase project paused or restarting → Supabase dashboard → **Restore project**. |
| Images upload but don’t show | Supabase → **Storage** → `wod-media` → **Edit bucket** → switch **Public bucket** on. |
| “File too large” on an upload | Free Supabase allows 50 MB per file. Use a YouTube link for long recordings. |
| `/admin/` keeps sending me to Setup and says disabled | Add `SETUP_TOKEN` in Render → **Environment**, wait for the redeploy, try again. |
| I forgot my admin password | On your computer with `.env` filled in: `npm run reset-password -- --email you@example.com` |
| Build fails at `npm install` | Render → **Settings** → make sure **Root Directory** is empty and the Build Command is exactly `npm install`. |
