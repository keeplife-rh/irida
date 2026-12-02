// All copy on the landing page. Everything here describes what the Irida node really does.

export const LINKS = [
  { label: "Playground", href: "/play" },
  { label: "Scan", href: "/scan" },
  { label: "Docs", href: "/docs" },
];

// where Irida lives outside this site
export const SOCIAL = { github: "https://github.com/keeplife-rh/irida", x: "https://x.com/irida_rh", npm: "https://www.npmjs.com/package/irida" };

export const NAV_CTA = { label: "Start a run", href: "/play" };

// two-line dual-tone headline; `tone: "dim"` words are drawn in titanium grey
export const HEADLINE: { text: string; tone?: "dim" }[][] = [
  [{ text: "Let" }, { text: "your" }, { text: "agent" }, { text: "out." }],
  [{ text: "Keep", tone: "dim" }, { text: "the", tone: "dim" }, { text: "keys", tone: "dim" }, { text: "in.", tone: "dim" }],
];
// the play pill sits after this many words of line one
export const PILL_AFTER = 0;
export const PILL = { href: "/play", label: "Watch a run in the playground" };

export const SUB = "Every agent run gets its own sealed machine. It can reach only the hosts you list, and it uses your API keys without ever seeing them.";

// the four guarantees, one line under the buttons
export const PILLARS = ["Allowlist egress", "Key broker", "Signed receipts", "Anchored on Robinhood Chain"];

export const CTAS = {
  secondary: { label: "Read the docs", href: "/docs" },
  primary: { label: "Start a free run", href: "/play" },
};

export const FEATURES_EYEBROW = "How it works";
export const FEATURES_HEADING: { text: string; tone?: "dim" }[][] = [
  [{ text: "Your agent gets the web." }],
  [{ text: "You keep", tone: "dim" }, { text: "the keys." }],
];

// the real two-step flow from the README: store a key once, run with an allowlist
export const CODE_LINES = [
  "$ echo $OPENAI_KEY |",
  "  irida secret add openai \\",
  "  https://api.openai.com \\",
  "  --only \"POST /v1/responses\"",
  "$ irida run --cloud \\",
  "  --allow pypi.org \\",
  "  --secret openai \\",
  "  -- python ask.py",
  "# ask.py calls the gate",
  "url = os.environ[\"IRIDA_GATE\"]",
  "post(url + \"/openai/v1/responses\")",
];

export const CARDS = {
  code: { title: "Two commands to start", body: "Store a key once, name the hosts, run. Your code calls the gate and the key is added on the way out." },
  keys: { title: "Keys stay outside", body: "The key is attached at the gate, outside the box. It never lands in the agent's env, files, output or receipt." },
  hosts: { title: "Only the hosts you name", body: "HTTPS to your allowlist and nothing else. Private and local addresses are refused, and each refusal is logged." },
  room: { title: "A clean room per run", body: "Every session boots a fresh machine with a read-only system. When the run ends, the machine is gone." },
  anchor: { title: "Signed, then anchored", body: "Each session closes with an ed25519 receipt. Every hour receipts are sealed into a Merkle batch on Robinhood Chain." },
};

export const FOOTER = { note: "Anchored on Robinhood Chain", copy: "© 2026 Irida · MIT" };

// The opening: the name, then one line that says what it does. The "lit" span carries the spectral colour.
export const INTRO: { line: { text: string; lit?: boolean }[]; caption: string } = {
  line: [{ text: "Your agent reaches " }, { text: "only what you name.", lit: true }],
  caption: "Sealed compute for agents",
};
