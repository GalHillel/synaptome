export function answerIn(terminal, answer, limitMs = 60_000) {
  let out = '';
  let asked = false;
  let timedOut = false;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      timedOut = true;
      terminal.kill();
    }, limitMs);
    terminal.onData((text) => {
      out += text;
      if (asked || !/anything else cancels/.test(out)) return;
      asked = true;
      terminal.write(`${answer}\r`);
    });
    terminal.onExit(({ exitCode }) => {
      clearTimeout(timer);
      resolve({ code: exitCode, out, asked, timedOut });
    });
  });
}
