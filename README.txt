OFFLINE USE
1. Keep index.html and the vendor/ folder together.
2. Double-click start_server.bat (Windows) or run: python3 start_server.py
   The app opens at http://localhost:8000/index.html. No internet needed.
Notes:
- SQL workbench works even by opening index.html directly (engine is embedded).
- Python needs the local server because browsers block WebAssembly/Workers from file://.
- Bundled Python packages: numpy, pandas, matplotlib, opencv-python, nltk, pillow, sqlite3, jedi (code completion) (+ dependencies).

TKINTER
Browsers have no Tk, so this app includes a tkinter-compatible layer that draws a window on the page.
Supported: Tk, Toplevel, Frame, LabelFrame, Label, Button, Entry, Text, Checkbutton, Radiobutton, Scale,
Listbox, Combobox (ttk), Canvas (line/rectangle/oval/polygon/text), StringVar/IntVar/DoubleVar/BooleanVar,
pack/grid/place, bind, after, messagebox (show* dialogs; ask* auto-answer Yes).
Differences from real Tk: mainloop() returns immediately and clicks are handled in the background;
Menu, Scrollbar, images and filedialog are stubs or missing.


SIGN IN, SIGN UP AND CATEGORIES OF USERS
The first page shows the two cards (Python IDE, SQL Workbench). When someone clicks a card and is not signed in, the sign-in panel opens on the same
page; after signing in, the chosen tool opens. There is ONE login for everybody:
- Normal and special users: user name = their email address, plus their own password.
- Administrator: the administrator user name (the first time you use it, you create the administrator password). While it is typed it shows as dots.
Sign-up asks for: Email (this becomes the user name), Full Name, School Name, Status (Teacher / Student / Assistant Professor / Professor / Others, and "Please specify"
appears only for Others), Mobile Number (optional), Password. A person who tries to sign up with an email that already exists is told so.
The sign-in fields are always empty and the browser is asked not to fill them in. Very common passwords (for example password1 or 12345678) are refused.
Accounts and passwords are kept in the user's own browser (passwords are hashed, never stored in plain text).
There are three categories (a category is not the same as a user: users are the persons, identified by their email):
- NORMAL: everybody who signs up starts as a Normal user.
- SPECIAL: only the administrator can make a user Special (dashboard > "Users & sign-up sheet"). Special users get their own set of rules.
- ADMINISTRATOR: always has everything.
The Status chosen at sign-up (Teacher, Student, Assistant Professor, Professor, Others) is just information that is saved; it has no effect on the category.

SUBMIT & INBOX (code from users to the administrator, and back)
The administrator can let chosen users SUBMIT the code of an editor (with a short note), read the administrator's REVIEW note, and receive code that the
administrator PUBLISHES. Nothing is ever pushed into an editor by surprise: code is loaded on purpose (after a confirmation), a backup is kept and Undo is available.
Set it up in the dashboard > "Submit & inbox":
1. Choose where submissions are stored (this is the "which method" question; there is no installer, so it is asked here):
   - On this server: needs start_server.py; stored in the file inbox.db next to it; limit 100,000 characters per submission.
   - In my Google Sheet: works without a server (for example GitHub Pages); needs the Apps Script connected and the sheet admin key; stored in the tabs
     "Submissions" and "Published"; limit 45,000 characters per submission (a Sheet cell holds 50,000). After updating the script, deploy a NEW version.
   - Choose automatically: the server if it is running, otherwise the Google Sheet. Press "Save changes" to keep the choice for everybody.
2. Add the emails of the users who may submit and receive (they need to log in again to see the new icons: a 📤 Submit and a 📥 Inbox icon in the Python and SQL
   toolbars). Only users added here have them; the administrator does not.
3. Submissions: search, filter "not reviewed yet", 👁 preview, 📂 load into your own editor (with Undo), ⬇ download, 🗑 delete, and a review note + Done tick that
   the user can read in their inbox. Each user's last 50 submissions are kept for 60 days; older ones are removed automatically.
4. Publish code to users: send what is in your Python or SQL editor, or a selected submission, to everybody who has the setting, to only the sender of the selected
   submission, or to the users you tick. Users find it under "From the administrator" in their inbox and load it when they choose.
Limits: a user can submit once every few seconds and at most 60 times an hour; user and review notes are plain text; the setting is checked at login.
With the server method, files inbox.db* are never served to browsers. Both methods use the same screens, so you can switch later (existing submissions stay where they were).

TERMS AND CONDITIONS, DISCLAIMER AND CREDITS
In the administrator dashboard, the tab "Terms & disclaimer" has plain-text boxes for the Terms and Conditions, the Disclaimer and the Credits.
- The texts are stored inside index.html itself (a small data block called legal-data), so every visitor gets them with the page.
- With start_server.py, pressing "Save changes" writes the texts into index.html on the server (the previous file is kept as index.html.bak).
  Everybody sees the new text the next time the page loads.
- Without the server (for example GitHub Pages), "Save changes" stores the texts in your browser only. Press "Download index.html with these texts" and
  replace index.html on your website with that file; then every visitor sees them.
- Terms and Conditions: shown FIRST when a new user chooses Sign up. The person must scroll through the whole text to the very end before the
  "I have read and accept" button works; only after that does the sign-up form continue, and the verification email is sent only after the form is submitted.
  Leave the box empty to skip this step. The time of acceptance is stored with the account.
- Disclaimer: shown in very small plain text at the end of the cards page. Leave the box empty to show nothing.
- Credits: acknowledgements (for example who built, taught or supported this). Tick where it is shown: at the very end of the cards page (below the disclaimer),
  in the About window, or both. Leave it empty to show nothing.
- All three are shown as plain text only (no formatting or links); line breaks are kept. Limits: 40000 characters (terms), 5000 (disclaimer), 2000 (credits).

EXAMPLES MANAGER (dashboard > Examples)
The administrator can add, change, delete and re-order the examples in the Python IDE and in the SQL Workbench, and choose which kind of user sees each one:
Normal, Special or Administrator (tick boxes per example; the header boxes tick a whole column for the examples currently listed by the search).
- New example: give it a name and the code (or press "Fill from my current editor"). The pencil changes the name or code; the dustbin deletes one; "Delete all"
  empties the list of the IDE you are looking at; "Restore the built-in examples" goes back to the examples that come with the app.
- By default every example is shown to everybody (the built-in lists). The first time you save, the whole list you see becomes the administrator's list.
- Press "Save changes" to publish. Like the legal texts, the examples are stored inside index.html (a data block called examples-data): with start_server.py the server
  writes them into index.html (the old file is kept as index.html.bak) and users see them the next time the page loads; without the server the list is kept in this
  browser and the "Download index.html with these examples" button gives you a file to put on your website.
- Limits: 200 examples per list, names up to 80 characters, code up to 20000 characters. The editors still start with their normal default text even if that example is deleted.
- A user sees the list for their own category (Normal or Special); the administrator sees the ones ticked for Administrator.

CHROME SAYS "CHANGE YOUR PASSWORD - FOUND IN A DATA BREACH"
That message comes from Chrome's own Password Manager, not from this app. Chrome compares the password a person types with lists of passwords leaked from
other websites; a password like password1 or 12345678 is on those lists. What to do: choose a unique password that is not used anywhere else (this app refuses
the commonest ones). If a person still sees it for a good password, they can click Chrome's "Check passwords" and change it, or switch off "Warn if passwords are
exposed" under Chrome Settings > Autofill and passwords > Google Password Manager > Settings. The sign-in form also asks Chrome not to offer to save passwords.

EMAIL VERIFICATION (6-digit code)
When someone signs up, a 6-digit code is emailed to them; the account is created, and the person is logged in, only after they type it in. Codes
are valid for 10 minutes, 5 wrong tries lock a code, and the person can ask for a new code after 60 seconds. Accounts created before this feature must
verify their email the next time they log in; after that no code is needed. The emails are sent by YOUR Google account through the Apps Script
(free Gmail: about 100 emails a day, Google Workspace: about 1500; that is the daily limit for new sign-ups and first-time verifications).
Verification needs the Google Apps Script below. If it is not connected, sign-ups are accepted without a code (and flagged as unverified).
Verification needs an internet connection; verified users can log in offline.

THE GOOGLE SHEET, THE SCRIPT, AND HOW TO SET THEM UP
Verified sign-ups are written to a Google Sheet, in the tab "Signups" (refused attempts go to the tab "Rejected").
The sheet is the one you attached the Apps Script to: it lives in the Google Drive of the Google account that created it.
1. Create a Google Sheet (sheets.google.com). Open Extensions > Apps Script. Delete the sample code and paste google_sheet_script.gs.
2. Near the top set ADMIN_KEY to a long secret that only you know, and ADMIN_EMAIL to the administrator's own email address (it is used only to reset or change
   the administrator password; the address is never sent to the browser). Save.
3. In the toolbar choose the function authorize_ and press Run. Google asks for permission (read/write this sheet and SEND EMAIL AS YOU).
   Click Advanced > Go to project > Allow. Without this step no verification email can be sent.
4. Deploy > New deployment > Web app > Execute as: Me, Who has access: Anyone. Copy the Web app URL (it ends with /exec).
   Note: this URL is NOT the link of the sheet. (After editing the script later: Deploy > Manage deployments > Edit > New version.)
5. In the app: log in as the administrator, open the 🛠 dashboard > "Users & sign-up sheet". Paste the web-app URL in Step 1, press "Test connection"
   (it tells you whether the script, the emailing and the admin key are ready), then press "Save changes". Paste the sheet's own link in Step 2 to open it from the app.
   With start_server.py this URL is shared with every user. If you host the files WITHOUT the server (for example GitHub Pages), each browser has its own
   settings, so also paste the URL into SHEET_URL:'' in index.html (open it in a text editor) so every visitor gets it.
Columns: Signed up at | Name | Email | Method | School | Status | Mobile | Special.  A Special column is added to older sheets automatically.
MAKING A USER SPECIAL (recorded in the Google Sheet)
Special status lives in the Special column of the sign-up sheet (1 = Special, empty = Normal). Open the dashboard > "Users & sign-up sheet" > Step 3, enter the
sheet admin key (ADMIN_KEY from the Apps Script) and click "Load users from the sheet". Tick or untick Special: the sheet is updated at once (no Save needed).
You can also type ANY email address and click "Make Special", even for a person who has not signed up yet; a placeholder row is added and is completed
automatically when that person signs up (they can still sign up normally). Un-ticking clears the cell (a placeholder row is removed again).
EVERY time a person logs in, the app asks the sheet whether that email is Special and applies the Normal or Special rules accordingly (if the internet is down, the
last known answer is used). A change therefore applies at the person's next login. Nothing about who is Special is published to other users; the page only asks
about the one email that is logging in. Special status needs the Google Apps Script to be connected; without it nobody can be Special.
Anybody promoted with the earlier (server-side) list is offered a one-time "Move ... into the sheet" button in the dashboard.

ADMINISTRATOR PASSWORD: FORGOT OR CHANGE (with an emailed code)
This needs the Google Apps Script to be connected and ADMIN_EMAIL to be set in it (see setup above; deploy a new version after setting it).
- FORGOT: on the sign-in panel type the administrator user name; a "Forgot the administrator password?" button appears (it is not shown otherwise).
  Press it, then "Send the code by email". A 6-digit code is emailed ONLY to ADMIN_EMAIL (valid 10 minutes, 5 tries, at most 3 code requests per hour for the whole app).
  Type the code and the new password; you are then logged in as administrator.
- CHANGE while logged in: dashboard > Account. Press "Send a code to the administrator email", type the code and the new password twice.
- With start_server.py the server itself confirms the code with the Apps Script before it accepts the new password (it only ever contacts your Google Apps Script URL),
  and all older administrator sessions are signed out. Without the server, the new password is stored in that browser only.
- If ADMIN_EMAIL is not set, no code is needed to change the password while logged in, and the Forgot button will report that the email is not set up.
- If the email service cannot be reached, changing or resetting the password is refused (it is never silently allowed).
- The emails use the same daily email limit as sign-ups (about 100 a day on free Gmail). Keep the administrator mailbox well protected: whoever controls it can reset the password.
- Fallback that always works: with start_server.py delete the file admin_secret.json and log in again to choose a new password (the older instructions below still apply).

ADMINISTRATOR DASHBOARD (sudo)
After you log in as sudo, a 🛠 button appears in the header. The dashboard has these tabs:
- Features: a full-width table with a search box and check boxes. For NORMAL users and for SPECIAL users separately, a feature works while its Enable box is ticked
  (everything starts ticked). Remove the tick to DISABLE a feature (it is greyed out and does not work); tick Hide to remove it from the screen completely (it
  also stops working). The header check boxes tick or untick every feature currently shown by the search. "Enable all" and "Copy Normal -> Special" are quick
  helpers. Press Save changes to keep the settings; they stay as saved until you change them. The administrator always has everything.
- Login control: block ALL users, or chosen users, temporarily (with an optional end time and message).
- Terms & disclaimer: the legal texts and the credits described above.
- Examples: the examples manager described above.
- Users & sign-up sheet: connect the script (web-app URL + Test connection), the sheet link, and the list of users with the Special tick boxes (see above).
- Account: change the administrator password, export / import settings, log out.
With start_server.py the settings are saved on the server (admin_config.json) and apply to everybody who uses that server; the password is checked
by the server (admin_secret.json). Without it, the settings are stored in the browser where you made them. Forgot the password? Delete
admin_secret.json (server mode) or clear this site's data (local mode). Saving packages into the app folder needs the administrator login.
Disabled features are blocked everywhere: the button, the keyboard (including shortcuts such as Ctrl+Enter) and drop-downs. Hidden ones disappear. Card rules (Python IDE / SQL Workbench) apply after login, so a special user can always reach the sign-in panel.

IMPORTANT LIMITS
- These restrictions are enforced by the page, so they stop normal use but not a determined technical user.
- Accounts live in each user's own browser. The sheet is used to log sign-ups, to detect an email that is already registered and to read the Special flag.

CODE HELP
Typing "(" after a function name shows its signature with the current argument in bold, plus a one-line description.
It uses the Python runtime (Jedi) once loaded; before that, a short built-in list covers common functions such as print and len.
It follows the same ⌨️ button as auto-completion. Press Esc to close it.
