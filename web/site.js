// Shared behaviour for the pages after the landing.

// A Copy button on every code block inside [data-copyable]. When a block shows a session (lines that start with "$ "),
// only the commands are copied, without the prompt and without what they printed.
for (const pre of document.querySelectorAll("[data-copyable] pre")) {
  const text = () => {
    const lines = pre.innerText.split("\n");
    const cmds = [];
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].startsWith("$ ")) continue;
      let line = lines[i].slice(2);
      while (line.endsWith("\\") && i + 1 < lines.length) line += "\n" + lines[++i];
      cmds.push(line);
    }
    return (cmds.length ? cmds.join("\n") : pre.innerText).trim();
  };
  const b = document.createElement("button");
  b.type = "button";
  b.className = "copy-btn";
  b.textContent = "Copy";
  b.setAttribute("aria-label", "Copy this code");
  b.onclick = async () => {
    try { await navigator.clipboard.writeText(text()); b.textContent = "Copied"; }
    catch { b.textContent = "Select and copy"; }
    setTimeout(() => { b.textContent = "Copy"; }, 1600);
  };
  // the button sits on a wrapper, so it stays put while a long line scrolls sideways
  const wrap = document.createElement("div");
  wrap.className = "has-copy";
  pre.replaceWith(wrap);
  wrap.append(pre, b);
}
