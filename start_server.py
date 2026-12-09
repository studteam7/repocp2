import sqlite3, contextlib, threading, shutil, urllib.request, urllib.parse, http.server, socketserver, webbrowser, os, sys, json, hashlib, zipfile, re, secrets, time
from urllib.parse import urlparse, parse_qs, unquote
ROOT = os.path.dirname(os.path.abspath(__file__)); os.chdir(ROOT)
PD = os.path.join(ROOT, 'vendor', 'pyodide'); LOCK = os.path.join(PD, 'pyodide-lock.json')
PORT = 8000
HOST = '0.0.0.0' if '--lan' in sys.argv else '127.0.0.1'   # --lan: let other computers on your network open the app
ADM = os.path.join(ROOT, 'admin_config.json'); SEC = os.path.join(ROOT, 'admin_secret.json')
TOK = set(); FAILS = []; RFAILS = []
SHEET_KEY = 'pyplay'        # must match KEY in the Apps Script
SCRIPT_RE = re.compile(r'https://script\.google\.com/macros/s/[^\s/]+/exec')

LEGAL_LOCK = threading.Lock()
LEGAL_RE = re.compile(r'(<script type="application/json" id="legal-data">)(.*?)(</script>)', re.S)
def esc_json(o):   # JSON that is safe inside an HTML <script> block
    t = json.dumps(o, ensure_ascii=False)
    return t.replace('<', '\\u003c').replace('>', '\\u003e').replace('&', '\\u0026').replace('\u2028', '\\u2028').replace('\u2029', '\\u2029')
def clean_text(v, maxlen):
    v = str(v or '').replace('\r\n', '\n').replace('\r', '\n')
    return ''.join(ch for ch in v if ch in '\n\t' or ord(ch) >= 32).strip()[:maxlen]
EX_RE = re.compile(r'(<script type="application/json" id="examples-data">)(.*?)(</script>)', re.S)
def clean_code(v, maxlen):      # keeps the layout of the code (only control characters are removed)
    v = str(v or '').replace('\r\n', '\n').replace('\r', '\n')
    return ''.join(ch for ch in v if ch in '\n\t' or ord(ch) >= 32)[:maxlen]
def clean_examples(d):
    # None (= use the built-in examples) or {'python': [...], 'sql': [...]} with items {'n': name, 'c': code, 'k': [categories that see it]}
    if d is None: return None
    if not isinstance(d, dict): raise ValueError('bad data')
    out = {}
    for tool in ('python', 'sql'):
        items = d.get(tool)
        if not isinstance(items, list): raise ValueError('the list of ' + tool + ' examples is missing')
        lst = []
        for x in items[:200]:
            if not isinstance(x, dict): continue
            n = clean_text(str(x.get('n') or '').replace('\n', ' '), 80)
            if not n: continue
            ks = x.get('k') if isinstance(x.get('k'), list) else []
            lst.append({'n': n, 'c': clean_code(x.get('c'), 20000), 'k': [c for c in ('normal', 'special', 'admin') if c in ks]})
        out[tool] = lst
    return out
def write_examples(data):
    p = os.path.join(ROOT, 'index.html')
    with LEGAL_LOCK:
        src = open(p, encoding='utf-8').read()
        m = EX_RE.search(src)
        if not m: raise ValueError('index.html has no examples-data block')
        new = src[:m.start(2)] + ('null' if data is None else esc_json(data)) + src[m.end(2):]
        shutil.copyfile(p, p + '.bak')
        tmp = p + '.tmp'
        open(tmp, 'w', encoding='utf-8').write(new)
        os.replace(tmp, p)
def write_legal(terms, disclaimer, credits='', credits_footer=True, credits_about=True):
    p = os.path.join(ROOT, 'index.html')
    with LEGAL_LOCK:
        src = open(p, encoding='utf-8').read()
        m = LEGAL_RE.search(src)
        if not m: raise ValueError('index.html has no legal-data block')
        new = src[:m.start(2)] + esc_json({'terms': terms, 'disclaimer': disclaimer, 'credits': credits, 'cf': bool(credits_footer), 'ca': bool(credits_about)}) + src[m.end(2):]
        shutil.copyfile(p, p + '.bak')
        tmp = p + '.tmp'
        open(tmp, 'w', encoding='utf-8').write(new)
        os.replace(tmp, p)
CATS = ('normal', 'special')
# ---------------- Submit & inbox (server method) ----------------
INBOX_DB = os.path.join(ROOT, 'inbox.db'); INBOX_LOCK = threading.Lock()
INBOX_MAX_CODE = 100000; INBOX_KEEP = 50; INBOX_DAYS = 60       # 100 000 characters per submission; keep the last 50 per user for 60 days
SUBMIT_LAST = {}; SUBMIT_HOUR = {}
EMAIL_RE = re.compile(r'[^\s@]+@[^\s@]+\.[^\s@]+')
@contextlib.contextmanager
def inbox_conn():
    with INBOX_LOCK:
        c = sqlite3.connect(INBOX_DB, timeout=10); c.row_factory = sqlite3.Row
        try:
            c.executescript('''CREATE TABLE IF NOT EXISTS submissions(id TEXT PRIMARY KEY, at INTEGER, email TEXT, name TEXT, tool TEXT, note TEXT, review TEXT DEFAULT '', reviewed INTEGER DEFAULT 0, code TEXT);
                CREATE TABLE IF NOT EXISTS published(id TEXT PRIMARY KEY, at INTEGER, dest TEXT, tool TEXT, title TEXT, code TEXT);
                CREATE TABLE IF NOT EXISTS inbox_users(email TEXT PRIMARY KEY);
                CREATE INDEX IF NOT EXISTS s_email ON submissions(email, at);''')
            yield c; c.commit()
        finally: c.close()
def now_ms(): return int(time.time() * 1000)
def norm_email(v):
    v = str(v or '').strip().lower()
    return v if len(v) <= 120 and EMAIL_RE.fullmatch(v) else ''
def clip(v, n): return ''.join(ch for ch in str(v or '') if ch in '\n\t' or ord(ch) >= 32)[:n]
def prune(c, email=None):
    cut = now_ms() - INBOX_DAYS * 86400000
    c.execute('DELETE FROM submissions WHERE at < ?', (cut,)); c.execute('DELETE FROM published WHERE at < ?', (cut,))
    if email: c.execute('DELETE FROM submissions WHERE email = ? AND id NOT IN (SELECT id FROM submissions WHERE email = ? ORDER BY at DESC LIMIT ?)', (email, email, INBOX_KEEP))
def addressed(row, email, enabled):
    if row['dest'] == 'all': return enabled
    try: return email in json.loads(row['dest'])
    except Exception: return False
def norm_rules(r):
    # {'normal': {id: 'disable'|'hide'}, 'special': {...}}. Everybody who signs up is Normal; only the administrator makes a user Special.
    # Older files may use 'student' (same as normal), 'teacher' (ignored) or a flat dict (also the normal rules).
    ok = lambda v: v in ('disable', 'hide')
    clean = lambda d: {str(k)[:60]: v for k, v in list(d.items())[:300] if ok(v)}
    out = {c: {} for c in CATS}
    if isinstance(r, dict):
        if any(isinstance(r.get(c), dict) for c in ('normal', 'student', 'special', 'teacher')):
            src = r.get('normal') if isinstance(r.get('normal'), dict) else r.get('student')
            if isinstance(src, dict): out['normal'] = clean(src)
            if isinstance(r.get('special'), dict): out['special'] = clean(r['special'])
        else: out['normal'] = clean(r)
    return out
def rules():
    try: return norm_rules(json.load(open(ADM)).get('rules', {}))
    except Exception: return norm_rules({})
def _cfg():
    try: return json.load(open(ADM))
    except Exception: return {}
def clean_policy(p):
    p = p if isinstance(p, dict) else {}
    a = p.get('all') if isinstance(p.get('all'), dict) else {}
    def until(v):
        try: return max(0, int(v or 0))
        except Exception: return 0
    users = {}
    if isinstance(p.get('users'), dict):
        for e, v in list(p['users'].items())[:500]:
            e = str(e).strip().lower()
            if re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+', e) and len(e) <= 120:
                users[e] = {'until': until(v.get('until') if isinstance(v, dict) else 0)}
    link = str(p.get('sheetLink', ''))[:300]
    if link and not link.startswith('https://docs.google.com/spreadsheets/'): link = ''
    special = {}
    if isinstance(p.get('special'), dict):
        for e in list(p['special'])[:500]:
            e = str(e).strip().lower()
            if re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+', e) and len(e) <= 120: special[e] = 1
    mode = p.get('inboxMode', '') if p.get('inboxMode', '') in ('server', 'sheet') else ''
    url = str(p.get('sheetUrl', ''))[:300]
    if url and not re.fullmatch(r'https://script\.google\.com/macros/s/[^\s/]+/exec', url): url = ''
    return {'all': {'on': bool(a.get('on')), 'until': until(a.get('until')), 'msg': str(a.get('msg', ''))[:200]}, 'users': users, 'special': special, 'sheetLink': link, 'sheetUrl': url, 'inboxMode': mode}
def policy(): return clean_policy(_cfg().get('policy'))
def public_policy():   # emails are not sent to browsers, only their SHA-256 hashes
    p = policy()
    return {'all': p['all'], 'sheetUrl': p['sheetUrl'], 'inboxMode': p['inboxMode'],  'h': {hashlib.sha256(e.encode()).hexdigest(): v['until'] for e, v in p['users'].items()}}
def sheet_url():
    # the Apps Script URL: saved in the dashboard (admin_config.json) or written in index.html as SHEET_URL:'...'. Only Google Apps Script URLs are ever used.
    u = str(policy().get('sheetUrl', ''))
    if SCRIPT_RE.fullmatch(u): return u
    try:
        m = re.search(r"SHEET_URL:\s*'(https://script\.google\.com/macros/s/[^\s'/]+/exec)'", open(os.path.join(ROOT, 'index.html'), encoding='utf-8').read())
        return m.group(1) if m else ''
    except Exception: return ''
def ask_script(params):
    # one GET to the Apps Script; returns its JSON answer, None if no URL is known, or {'ok': False, 'error': 'unreachable'}
    url = sheet_url()
    if not url: return None
    try:
        with urllib.request.urlopen(url + '?' + urllib.parse.urlencode(params), timeout=20) as r: return json.loads(r.read().decode())
    except Exception: return {'ok': False, 'error': 'unreachable'}
def phash(pw, salt): return hashlib.pbkdf2_hmac('sha256', pw.encode(), bytes.fromhex(salt), 200000).hex()
def setpw(pw):
    salt = secrets.token_hex(16); json.dump({'salt': salt, 'hash': phash(pw, salt)}, open(SEC, 'w'))
def checkpw(pw):
    try: d = json.load(open(SEC))
    except Exception: return False
    return secrets.compare_digest(phash(pw, d['salt']), d['hash'])

def norm(fn): return fn.split('-')[0].lower().replace('_', '-')

def register(fn):
    lock = json.load(open(LOCK)); path = os.path.join(PD, fn); z = zipfile.ZipFile(path)
    names = z.namelist()
    top = sorted({n.split('/')[0] for n in names if '.dist-info' not in n and '.data/' not in n and (('/' in n) or n.endswith('.py'))})
    imports = [t[:-3] if t.endswith('.py') else t for t in top]
    meta = next((n for n in names if n.endswith('METADATA')), None)
    deps = []
    if meta:
        for l in z.read(meta).decode('utf8', 'ignore').splitlines():
            if l.startswith('Requires-Dist:') and 'extra ==' not in l:
                d = re.split(r'[ ;<>=!~(\[]', l.split(': ', 1)[1])[0].lower().replace('_', '-')
                if d in lock['packages']: deps.append(d)
    n = norm(fn)
    lock['packages'][n] = {'name': n, 'version': fn.split('-')[1], 'file_name': fn, 'install_dir': 'site',
        'sha256': hashlib.sha256(open(path, 'rb').read()).hexdigest(), 'package_type': 'package', 'imports': imports, 'depends': deps}
    json.dump(lock, open(LOCK, 'w'))

def unregister(fn):
    lock = json.load(open(LOCK)); n = norm(fn)
    if n in lock['packages'] and lock['packages'][n]['file_name'] == fn:
        del lock['packages'][n]; json.dump(lock, open(LOCK, 'w'))
    p = os.path.join(PD, fn)
    if os.path.exists(p): os.remove(p)

def safe(fn): return bool(re.fullmatch(r'[A-Za-z0-9_.+!-]+\.whl', fn))

class H(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.wasm': 'application/wasm', '.js': 'text/javascript', '.mjs': 'text/javascript'}
    def end_headers(self):                     # always re-check index.html so edited texts show at once
        if urlparse(self.path).path in ('/', '/index.html'): self.send_header('Cache-Control', 'no-cache')
        super().end_headers()
    def inbox_user(self, op, d):
        email = norm_email(d.get('email'))
        if not email: return self.js({'ok': False, 'error': 'Bad email address.'}, 400)
        with inbox_conn() as c:
            enabled = c.execute('SELECT 1 FROM inbox_users WHERE email = ?', (email,)).fetchone() is not None
            if op == 'status': return self.js({'ok': True, 'enabled': enabled})
            if not enabled: return self.js({'ok': False, 'code': 'notenabled', 'error': 'Submitting is not enabled for your account.'}, 403)
            if op == 'submit':
                tool = d.get('tool'); code = str(d.get('code') or '')
                if tool not in ('python', 'sql'): return self.js({'ok': False, 'error': 'Unknown editor.'}, 400)
                if not code.strip(): return self.js({'ok': False, 'error': 'The editor is empty, so there is nothing to submit.'}, 400)
                if len(code) > INBOX_MAX_CODE: return self.js({'ok': False, 'error': 'That is too long to submit (limit %d characters).' % INBOX_MAX_CODE}, 413)
                t = time.time(); hist = [x for x in SUBMIT_HOUR.get(email, []) if t - x < 3600]
                if t - SUBMIT_LAST.get(email, 0) < 5: return self.js({'ok': False, 'error': 'Please wait a few seconds before submitting again.'}, 429)
                if len(hist) >= 60: return self.js({'ok': False, 'error': 'Too many submissions this hour. Please try again later.'}, 429)
                SUBMIT_LAST[email] = t; hist.append(t); SUBMIT_HOUR[email] = hist
                sid = secrets.token_hex(8)
                c.execute('INSERT INTO submissions(id, at, email, name, tool, note, code) VALUES (?,?,?,?,?,?,?)', (sid, now_ms(), email, clip(d.get('name'), 60) or email, tool, clip(d.get('note'), 200), code))
                prune(c, email)
                return self.js({'ok': True, 'id': sid})
            prune(c)
            if op == 'mine':
                subs = [dict(id=r['id'], at=r['at'], tool=r['tool'], note=r['note'], review=r['review'], reviewed=r['reviewed']) for r in c.execute('SELECT id, at, tool, note, review, reviewed FROM submissions WHERE email = ? ORDER BY at DESC', (email,))]
                pubs = [dict(id=r['id'], at=r['at'], tool=r['tool'], title=r['title']) for r in c.execute('SELECT id, at, dest, tool, title FROM published ORDER BY at DESC LIMIT 300') if addressed(r, email, enabled)]
                return self.js({'ok': True, 'submissions': subs, 'inbox': pubs})
            sid = str(d.get('id') or '')
            if op == 'subget':
                r = c.execute('SELECT tool, code FROM submissions WHERE id = ? AND email = ?', (sid, email)).fetchone()
                return self.js({'ok': True, 'tool': r['tool'], 'code': r['code']}) if r else self.js({'ok': False, 'error': 'Not found.'}, 404)
            if op == 'pubget':
                r = c.execute('SELECT dest, tool, title, code FROM published WHERE id = ?', (sid,)).fetchone()
                return self.js({'ok': True, 'tool': r['tool'], 'title': r['title'], 'code': r['code']}) if r and addressed(r, email, enabled) else self.js({'ok': False, 'error': 'Not found.'}, 404)
        return self.js({'ok': False, 'error': 'unknown'}, 404)
    def inbox_admin(self, op, d):      # the administrator is logged in (token already checked)
        with inbox_conn() as c:
            prune(c)
            sid = str(d.get('id') or '')
            if op == 'list':
                rows = [dict(id=r['id'], at=r['at'], email=r['email'], name=r['name'], tool=r['tool'], note=r['note'], review=r['review'], reviewed=r['reviewed'], len=r['n'])
                        for r in c.execute('SELECT id, at, email, name, tool, note, review, reviewed, length(code) AS n FROM submissions ORDER BY at DESC LIMIT 500')]
                return self.js({'ok': True, 'rows': rows})
            if op == 'get':
                r = c.execute('SELECT * FROM submissions WHERE id = ?', (sid,)).fetchone()
                return self.js({'ok': True, **{k: r[k] for k in r.keys()}}) if r else self.js({'ok': False, 'error': 'Not found.'}, 404)
            if op == 'review':
                c.execute('UPDATE submissions SET review = ?, reviewed = ? WHERE id = ?', (clip(d.get('review'), 1000), 1 if d.get('reviewed') else 0, sid)); return self.js({'ok': True})
            if op == 'delete':
                c.execute('DELETE FROM submissions WHERE id = ?', (sid,)); return self.js({'ok': True})
            if op == 'users': return self.js({'ok': True, 'users': [r['email'] for r in c.execute('SELECT email FROM inbox_users ORDER BY email')]})
            if op == 'setuser':
                e = norm_email(d.get('email'))
                if not e: return self.js({'ok': False, 'error': 'That is not a valid email address.'}, 400)
                if d.get('on'): c.execute('INSERT OR IGNORE INTO inbox_users(email) VALUES (?)', (e,))
                else: c.execute('DELETE FROM inbox_users WHERE email = ?', (e,))
                return self.js({'ok': True})
            if op == 'publish':
                tool = d.get('tool'); code = str(d.get('code') or ''); to = d.get('to') if isinstance(d.get('to'), dict) else {}
                if tool not in ('python', 'sql') or not code.strip(): return self.js({'ok': False, 'error': 'There is nothing to publish.'}, 400)
                if len(code) > INBOX_MAX_CODE: return self.js({'ok': False, 'error': 'That is too long (limit %d characters).' % INBOX_MAX_CODE}, 413)
                if to.get('mode') == 'all': dest = 'all'; count = c.execute('SELECT COUNT(*) FROM inbox_users').fetchone()[0]
                else:
                    em = sorted({norm_email(x) for x in (to.get('emails') or [])[:500]} - {''})
                    if not em: return self.js({'ok': False, 'error': 'Choose at least one recipient.'}, 400)
                    dest = json.dumps(em); count = len(em)
                c.execute('INSERT INTO published(id, at, dest, tool, title, code) VALUES (?,?,?,?,?,?)', (secrets.token_hex(8), now_ms(), dest, tool, clip(d.get('title'), 100), code))
                return self.js({'ok': True, 'count': count})
        return self.js({'ok': False, 'error': 'unknown'}, 404)
    def reply(self, code, msg):
        b = msg.encode(); self.send_response(code); self.send_header('Content-Type', 'text/plain'); self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)
    def js(self, obj, code=200):
        b = json.dumps(obj).encode(); self.send_response(code); self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(b))); self.send_header('Cache-Control', 'no-store'); self.end_headers(); self.wfile.write(b)
    def admin(self, name, d):
        pw = str(d.get('password', ''))
        if name == 'setup':
            if os.path.exists(SEC): return self.js({'error': 'An admin password is already set.'}, 403)
            if len(pw) < 6: return self.js({'error': 'Password must be at least 6 characters.'}, 400)
            setpw(pw); t = secrets.token_hex(16); TOK.add(t); return self.js({'token': t})
        if name == 'login':
            now = time.time(); FAILS[:] = [x for x in FAILS if now - x < 60]
            if len(FAILS) >= 5: return self.js({'error': 'Too many attempts. Wait a minute and try again.'}, 429)
            if checkpw(pw): t = secrets.token_hex(16); TOK.add(t); return self.js({'token': t})
            FAILS.append(now); time.sleep(0.5); return self.js({'error': 'Wrong password.'}, 403)
        if name == 'reset':      # forgot the password: a one-time token proves that the code from the administrator's email was entered
            now = time.time(); RFAILS[:] = [x for x in RFAILS if now - x < 3600]
            if len(RFAILS) >= 10: return self.js({'error': 'Too many attempts. Try again in an hour.'}, 429)
            if len(pw) < 6: return self.js({'error': 'Password must be at least 6 characters.'}, 400)
            res = ask_script({'action': 'adminconsume', 'key': SHEET_KEY, 'token': str(d.get('resetToken', ''))})
            if res is None: return self.js({'error': 'Email reset needs the Apps Script web-app URL: save it in the dashboard (Users tab) or put it in SHEET_URL in index.html.'}, 400)
            if res.get('error') == 'unreachable': return self.js({'error': 'The server could not reach the email service. Try again.'}, 502)
            if not res.get('ok'): RFAILS.append(now); return self.js({'error': 'The code was not accepted or has expired. Request a new code.'}, 403)
            setpw(pw); TOK.clear(); t = secrets.token_hex(16); TOK.add(t); return self.js({'token': t})
        if d.get('token') not in TOK: return self.js({'error': 'Not logged in.'}, 401)
        if name.startswith('inbox_'): return self.inbox_admin(name[6:], d)
        if name == 'legal':
            terms, disc, credits = clean_text(d.get('terms'), 40000), clean_text(d.get('disclaimer'), 5000), clean_text(d.get('credits'), 2000)
            try: write_legal(terms, disc, credits, d.get('creditsFooter', True) is not False, d.get('creditsAbout', True) is not False)
            except Exception as e: return self.js({'error': 'Could not write the texts into index.html: ' + str(e)}, 500)
            return self.js({'ok': True})
        if name == 'examples':
            try: write_examples(clean_examples(d.get('data')))
            except Exception as e: return self.js({'error': 'Could not write the examples into index.html: ' + str(e)}, 400)
            return self.js({'ok': True})
        if name == 'save':
            r = norm_rules(d.get('rules', {}))
            pol = clean_policy(d['policy']) if 'policy' in d else policy()
            json.dump({'rules': r, 'policy': pol}, open(ADM, 'w')); return self.js({'ok': True})
        if name == 'getpolicy': return self.js({'policy': policy()})
        if name == 'password':
            if len(pw) < 6: return self.js({'error': 'Password must be at least 6 characters.'}, 400)
            if sheet_url():       # when the administrator email is set up, an emailed code is required to change the password
                ping = ask_script({'action': 'ping', 'key': SHEET_KEY})
                if not ping or ping.get('error') == 'unreachable': return self.js({'error': 'The server could not reach the email service to check the code. Try again.'}, 502)
                if ping.get('ok') and ping.get('adminEmail'):
                    res = ask_script({'action': 'adminconsume', 'key': SHEET_KEY, 'token': str(d.get('resetToken', ''))})
                    if not res or not res.get('ok'): return self.js({'error': 'An emailed code is required to change the password (it was missing, wrong or expired).'}, 403)
            setpw(pw); return self.js({'ok': True})
        if name == 'logout': TOK.discard(d.get('token')); return self.js({'ok': True})
        self.js({'error': 'unknown request'}, 404)
    def do_GET(self):
        p = urlparse(self.path).path
        if p == '/__pkg/ping': return self.reply(200, 'ok')
        if p == '/__admin/status': return self.js({'server': True, 'setup': os.path.exists(SEC), 'rules': rules(), 'policy': public_policy()})
        if os.path.basename(p) in ('admin_secret.json', 'admin_config.json') or p.endswith('.bak') or p.endswith('.tmp') or os.path.basename(p).startswith('inbox.db'): return self.reply(404, 'not found')
        super().do_GET()
    def do_POST(self):
        u = urlparse(self.path)
        if u.path.startswith('/__admin/'):
            n = int(self.headers.get('Content-Length', 0))
            if n > 1000000: return self.js({'error': 'too large'}, 413)
            try: d = json.loads(self.rfile.read(n) or b'{}')
            except Exception: return self.js({'error': 'bad request'}, 400)
            return self.admin(u.path.split('/')[-1], d if isinstance(d, dict) else {})
        if u.path.startswith('/__inbox/'):
            n = int(self.headers.get('Content-Length', 0))
            if n > 1000000: return self.js({'ok': False, 'error': 'That is too large.'}, 413)
            try: d = json.loads(self.rfile.read(n) or b'{}')
            except Exception: return self.js({'ok': False, 'error': 'bad request'}, 400)
            return self.inbox_user(u.path.split('/')[-1], d if isinstance(d, dict) else {})
        if u.path != '/__pkg/upload': return self.reply(404, 'not found')
        if self.headers.get('X-Admin-Token') not in TOK: return self.reply(401, 'Administrator login required')
        fn = parse_qs(u.query).get('name', [''])[0]
        if not safe(fn): return self.reply(400, 'bad file name')
        data = self.rfile.read(int(self.headers.get('Content-Length', 0)))
        open(os.path.join(PD, fn), 'wb').write(data)
        try: register(fn); self.reply(200, 'Saved ' + fn + ' into vendor/pyodide (reload the page to use it natively).')
        except Exception as e: self.reply(500, 'Saved file but could not register: ' + str(e))
    def do_DELETE(self):
        if self.headers.get('X-Admin-Token') not in TOK: return self.reply(401, 'Administrator login required')
        fn = unquote(urlparse(self.path).path.split('/')[-1])
        if not safe(fn): return self.reply(400, 'bad file name')
        unregister(fn); self.reply(200, 'removed')

socketserver.TCPServer.allow_reuse_address = True
with socketserver.ThreadingTCPServer((HOST, PORT), H) as s:
    url = f'http://localhost:{PORT}/index.html'
    print('Serving at', url, '(Ctrl+C to stop)'); print('Open to the network (--lan): anyone on it can use the app; the admin password protects the settings.' if HOST != '127.0.0.1' else ''); webbrowser.open(url)
    try: s.serve_forever()
    except KeyboardInterrupt: sys.exit(0)
