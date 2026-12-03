# irida

Sandboxes for agents, with a gate. Code runs in a sealed Irida sandbox, billed per second in USDG, with one way out:

- **Allowlist.** HTTPS only to the hosts you name. Names that resolve to private or local addresses are refused. Everything else gets a 403, and the refusal is logged.
- **Broker.** API keys stay on your machine and are added at the gate, outside the sandbox. Code calls `$IRIDA_GATE/<name>/<path>`. The key is never in the sandbox's environment, files, output or receipt.
- **Receipt.** When a session closes, the node signs one ed25519 receipt with the commands, seconds, money, an output hash and the gate log: host, method, path, status and bytes for every request.
- **Anchor.** Every hour, receipts are sealed into a merkle batch. Each batch head chains to the one before it and is posted to Robinhood Chain. The public node posts to [IridaAnchor `0xD2Ef95358f1a38b0ef4a30465B5FC265E5bab514`](https://explorer.mainnet.chain.robinhood.com/address/0xD2Ef95358f1a38b0ef4a30465B5FC265E5bab514) (chain 4663), which refuses any head that does not chain from the last one.

```sh
npx irida run --cloud --allow pypi.org,files.pythonhosted.org -- pip download requests
```

Try it with no key at all: `curl -XPOST https://api.irida.run/v1/try -d '{"worker":"python","cmd":"python3 -c \"print(2**64)\""}'` returns the output and its signed receipt.

A new account gets 0.02 USDG of cloud time on its first request, once. There is no signup: your account is an ed25519 key in `~/.irida`.

## Keys through the broker

```sh
echo "$OPENAI_API_KEY" | irida secret add openai https://api.openai.com --only "POST /v1/responses" --max 20
irida run --cloud --worker python --secret openai -- python ask.py
```

`--only` limits the calls the key may be used for (method and path, `*` one segment, `**` any) and `--max` how many per session. The gate checks both, adds the key outside the sandbox, and strips the key from anything the API sends back.

```python
# ask.py
import os, requests
r = requests.post(os.environ["IRIDA_GATE"] + "/openai/v1/responses", json={"model": "gpt-5", "input": "hi"})
```

## Agents (MCP)

```sh
claude mcp add irida -- npx -y irida mcp --allow pypi.org,files.pythonhosted.org,api.github.com
```

`--allow` sets the most an agent can open the gate to. An agent can ask for fewer hosts, never others. It uses your stored keys by name and never sees the values.

Tools: `irida_run`, `irida_session_open`, `irida_exec`, `irida_session_close`, `irida_account`, `irida_quote`, `irida_verify`, `irida_receipts`, `irida_prove`.

## Verify

```sh
irida verify <receipt.json | session id | receipt URL> [--log] [--offline] [--rpc <chain rpc>]
```

This checks the signature, prints the gate summary, checks the receipt's merkle path to its batch, then reads the anchoring transaction from Robinhood Chain itself and checks the contract holds that head.

## Prove the node

```sh
npx irida prove
```

Checks the node end to end with no key and no wallet. It runs a probe in a real sandbox through `POST /v1/try` and judges it from the signed receipt: signature, output hash, per-second billing, the gate refusing an unlisted host and the cloud metadata address (both in the signed gate log), the allowlisted host reached, a demo key added at the gate for an echo API while the box's environment holds no key and the echo comes back redacted, and no network outside the gate. Then it compares the public copy of the receipt, reads the node's own half-hourly self-check (`/v1/canary`), checks the signed manifest (`/v1/manifest`) and walks one anchored receipt down to the chain.

Docs: https://irida.run/docs · Playground: https://irida.run/play · Scan: https://irida.run/scan · X: https://x.com/irida_rh

MIT. Based on the MIT-licensed Chronark engine.
