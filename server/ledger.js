// Ledger: accounts, held funds and sessions in SQLite (node:sqlite). All money is integer micro-USDG.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export function openLedger(file) {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, pub TEXT NOT NULL, balance INTEGER NOT NULL DEFAULT 0, held INTEGER NOT NULL DEFAULT 0,
      created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS credits (
      n INTEGER PRIMARY KEY AUTOINCREMENT, account TEXT NOT NULL, amount INTEGER NOT NULL, note TEXT, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY, account TEXT NOT NULL, worker TEXT NOT NULL, rate INTEGER NOT NULL, budget INTEGER NOT NULL,
      opened INTEGER NOT NULL, closed INTEGER, seconds INTEGER, paid INTEGER, status TEXT NOT NULL, receipt TEXT);
    CREATE INDEX IF NOT EXISTS sessions_account ON sessions(account, status);
    CREATE TABLE IF NOT EXISTS deposits (
      id TEXT PRIMARY KEY, account TEXT NOT NULL, sender TEXT NOT NULL, amount INTEGER NOT NULL, tx TEXT NOT NULL, block INTEGER NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS batches (
      n INTEGER PRIMARY KEY, prev TEXT NOT NULL, root TEXT NOT NULL, head TEXT NOT NULL, count INTEGER NOT NULL,
      first INTEGER NOT NULL, last INTEGER NOT NULL, at INTEGER NOT NULL, chain INTEGER, tx TEXT, block INTEGER);
    CREATE TABLE IF NOT EXISTS batched (session TEXT PRIMARY KEY, batch INTEGER NOT NULL, i INTEGER NOT NULL, leaf TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS canaries (n INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, session TEXT, ok INTEGER NOT NULL, checks TEXT NOT NULL);
  `);
  const q = {
    get: db.prepare("SELECT * FROM accounts WHERE id = ?"),
    ins: db.prepare("INSERT OR IGNORE INTO accounts (id, pub, created) VALUES (?, ?, ?)"),
    credit: db.prepare("UPDATE accounts SET balance = balance + ? WHERE id = ?"),
    creditLog: db.prepare("INSERT INTO credits (account, amount, note, at) VALUES (?, ?, ?, ?)"),
    hold: db.prepare("UPDATE accounts SET balance = balance - ?, held = held + ? WHERE id = ? AND balance >= ?"),
    release: db.prepare("UPDATE accounts SET balance = balance + ?, held = held - ? WHERE id = ?"),
    sIns: db.prepare("INSERT INTO sessions (id, account, worker, rate, budget, opened, status) VALUES (?, ?, ?, ?, ?, ?, 'open')"),
    sGet: db.prepare("SELECT * FROM sessions WHERE id = ?"),
    sOpen: db.prepare("SELECT * FROM sessions WHERE status = 'open'"),
    sCount: db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE account = ? AND status = 'open'"),
    sClose: db.prepare("UPDATE sessions SET closed = ?, seconds = ?, paid = ?, status = ?, receipt = ? WHERE id = ? AND status = 'open'"),
    dGet: db.prepare("SELECT 1 FROM deposits WHERE id = ?"),
    dIns: db.prepare("INSERT INTO deposits (id, account, sender, amount, tx, block, at) VALUES (?, ?, ?, ?, ?, ?, ?)"),
    dList: db.prepare("SELECT amount, tx, block, at FROM deposits WHERE account = ? ORDER BY block DESC LIMIT ?"),
    mGet: db.prepare("SELECT v FROM meta WHERE k = ?"),
    mSet: db.prepare("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v"),
    tGiven: db.prepare("SELECT 1 FROM credits WHERE account = ? AND note LIKE 'trial%' LIMIT 1"),
    tDay: db.prepare("SELECT COALESCE(SUM(amount), 0) AS s FROM credits WHERE note LIKE 'trial%' AND at > ?"),
    tIp: db.prepare("SELECT COUNT(*) AS n FROM credits WHERE note = ? AND at > ?"),
    stS: db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(seconds), 0) AS secs, COALESCE(SUM(paid), 0) AS paid FROM sessions WHERE status != 'open'"),
    stD: db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS s FROM deposits"),
    stA: db.prepare("SELECT COUNT(*) AS n FROM accounts"),
    stR: db.prepare("SELECT id, worker, seconds, paid, closed FROM sessions WHERE status != 'open' AND seconds > 0 ORDER BY closed DESC LIMIT ?"),
    feed: db.prepare("SELECT s.id, s.account, s.worker, s.closed, s.seconds, s.paid, s.budget, s.status, s.receipt, b.batch FROM sessions s LEFT JOIN batched b ON b.session = s.id WHERE s.status NOT IN ('open', 'failed') ORDER BY s.closed DESC LIMIT ?"),
    refilled: db.prepare("SELECT COALESCE(SUM(amount), 0) AS s FROM credits WHERE account = ? AND note = 'try refill' AND at > ?"),
    cIns: db.prepare("INSERT INTO canaries (at, session, ok, checks) VALUES (?, ?, ?, ?)"),
    cList: db.prepare("SELECT * FROM canaries ORDER BY n DESC LIMIT ?"),
    sList: db.prepare("SELECT id, worker, opened, closed, seconds, paid, status FROM sessions WHERE account = ? ORDER BY opened DESC LIMIT ?"),
  };
  const tx_ = (fn) => { db.exec("BEGIN IMMEDIATE"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; } };
  const big = (r) => r && { ...r, balance: BigInt(r.balance), held: BigInt(r.held) };

  return {
    account: (id) => big(q.get.get(id)),
    /** A one-time free trial credit for a new account, capped per client (hashed address) and per day across the node. */
    trial(id, amount, client, { perClient = 2, dayCap = 0n } = {}) {
      return tx_(() => {
        if (q.tGiven.get(id)) return 0n;
        const since = Date.now() - 864e5, note = "trial " + client;
        if (dayCap && BigInt(q.tDay.get(since).s) + amount > dayCap) return 0n;
        if (q.tIp.get(note, since).n >= perClient) return 0n;
        q.credit.run(amount, id); q.creditLog.run(id, amount, note, Date.now());
        return amount;
      });
    },
    stats(recent = 8) {
      const s = q.stS.get(), d = q.stD.get();
      return { sessions: s.n, seconds: s.secs, paid: BigInt(s.paid), deposits: d.n, deposited: BigInt(d.s), accounts: q.stA.get().n, recent: q.stR.all(recent) };
    },
    /** Public activity, newest first, with the anchored batch each receipt landed in (null until its batch is sealed). */
    feed: (limit = 20) => q.feed.all(limit),
    /** Tops the node's own try account up to `daily` once a day: the compute the operator gives away, written down as such. */
    refill(id, daily) {
      return tx_(() => {
        const a = q.get.get(id); if (!a || !daily) return 0n;
        if (BigInt(q.refilled.get(id, Date.now() - 864e5).s) > 0n) return 0n;
        const need = daily - BigInt(a.balance); if (need <= 0n) return 0n;
        q.credit.run(need, id); q.creditLog.run(id, need, "try refill", Date.now());
        return need;
      });
    },
    addCanary: ({ at, session, ok, checks }) => q.cIns.run(at, session, ok ? 1 : 0, JSON.stringify(checks)),
    canaries: (limit = 24) => q.cList.all(limit).map((r) => ({ n: r.n, at: r.at, session: r.session, ok: !!r.ok, checks: JSON.parse(r.checks) })),
    ensure: (id, pub) => { q.ins.run(id, pub, Date.now()); return big(q.get.get(id)); },
    credit(id, amount, note = "") {
      return tx_(() => {
        if (!q.get.get(id)) throw new Error("unknown account (it is created on its first request)");
        q.credit.run(amount, id); q.creditLog.run(id, amount, note, Date.now());
        return big(q.get.get(id));
      });
    },
    // Moves `budget` from balance to held and records the session, or throws if the balance is short.
    openSession({ id, account, worker, rate, budget, opened }) {
      return tx_(() => {
        if (q.hold.run(budget, budget, account, budget).changes !== 1) throw Object.assign(new Error("balance too low for that budget"), { status: 402 });
        q.sIns.run(id, account, worker, rate, budget, opened);
        return q.sGet.get(id);
      });
    },
    // Releases the hold, keeps `paid`, refunds the rest. Idempotent: a closed session is returned unchanged.
    closeSession(id, { closed, seconds, paid, status, receipt }) {
      return tx_(() => {
        const s = q.sGet.get(id);
        if (!s || s.status !== "open") return s;
        const budget = BigInt(s.budget);
        q.release.run(budget - paid, budget, s.account);
        q.sClose.run(closed, seconds, paid, status, receipt, id);
        return q.sGet.get(id);
      });
    },
    // An on-chain deposit, credited once per (tx, log index) even if the watcher sees it again.
    deposit({ id, account, sender, amount, tx, block }) {
      return tx_(() => {
        if (q.dGet.get(id)) return false;
        q.ins.run(account, "", Date.now());
        q.credit.run(amount, account);
        q.dIns.run(id, account, sender, amount, tx, block, Date.now());
        q.creditLog.run(account, amount, "deposit " + tx, Date.now());
        return true;
      });
    },
    deposits: (account, limit = 10) => q.dList.all(account, limit),
    meta: (k) => q.mGet.get(k)?.v ?? null,
    setMeta: (k, v) => q.mSet.run(k, String(v)),
    session: (id) => q.sGet.get(id),
    openSessions: () => q.sOpen.all(),
    countOpen: (account) => q.sCount.get(account).n,
    sessions: (account, limit = 20) => q.sList.all(account, limit),
    close: () => db.close(),
    // anchoring: receipts closed after the last batch, and the batches themselves
    unbatched: (limit = 5000) => db.prepare("SELECT s.id, s.closed, s.receipt FROM sessions s LEFT JOIN batched b ON b.session = s.id WHERE s.status != 'open' AND s.receipt IS NOT NULL AND b.session IS NULL ORDER BY s.closed, s.id LIMIT ?").all(limit),
    lastBatch: () => db.prepare("SELECT * FROM batches ORDER BY n DESC LIMIT 1").get(),
    batch: (n) => db.prepare("SELECT * FROM batches WHERE n = ?").get(n),
    batches: (limit) => db.prepare("SELECT * FROM batches ORDER BY n DESC LIMIT ?").all(limit),
    lastPosted: () => db.prepare("SELECT n FROM batches WHERE tx IS NOT NULL ORDER BY n DESC LIMIT 1").get(),
    unposted: () => db.prepare("SELECT * FROM batches WHERE tx IS NULL ORDER BY n").all(),
    batchLeaves: (n) => db.prepare("SELECT leaf FROM batched WHERE batch = ? ORDER BY i").all(n).map((r) => r.leaf),
    batchedOf: (session) => db.prepare("SELECT * FROM batched WHERE session = ?").get(session),
    addBatch(b, rows) {
      return tx_(() => {
        db.prepare("INSERT INTO batches (n, prev, root, head, count, first, last, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(b.n, b.prev, b.root, b.head, b.count, b.first, b.last, b.at);
        const ins = db.prepare("INSERT INTO batched (session, batch, i, leaf) VALUES (?, ?, ?, ?)");
        rows.forEach((r, i) => ins.run(r.id, b.n, i, r.leaf));
      });
    },
    markPosted: (n, { chain, tx, block }) => db.prepare("UPDATE batches SET chain = ?, tx = ?, block = ? WHERE n = ?").run(chain, tx, block, n),
  };
}
