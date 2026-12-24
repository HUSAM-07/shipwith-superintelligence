// Return sends, Shift+Return starts a new line, Escape closes and keeps what was typed.
const $ = (id) => document.getElementById(id);
const [form, text, bot, status, button] = ["form", "text", "bot", "status", "send"].map($);
let sending = false;

const say = (message, bad = false) => {
  status.textContent = message;
  status.classList.toggle("bad", bad);
};
const refresh = () => (button.disabled = sending || !text.value.trim() || !bot.value);

quick.state().then((s) => {
  if (!s) return;
  for (const b of s.bots) bot.add(new Option(b.name, b.id));
  if (s.bots.some((b) => b.id === s.botId)) bot.value = s.botId;
  if (!text.value) text.value = s.text;
  text.select();
  if (!s.bots.length) say("Can't reach your agents yet. Try again in a moment.");
  refresh();
});

for (const el of [text, bot])
  el.addEventListener("input", () => {
    quick.draft(text.value, bot.value);
    say("");
    refresh();
  });

addEventListener("keydown", (e) => {
  if (e.key === "Escape") quick.close();
  // Return also picks a word in Japanese, Chinese and Korean input: that one isn't a send.
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.target === text) {
    e.preventDefault();
    form.requestSubmit();
  }
});

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  refresh();
  if (button.disabled) return;
  sending = true;
  text.readOnly = true;
  refresh();
  say("Sending…");
  const problem = await quick.send(text.value, bot.value);
  sending = false;
  text.readOnly = false;
  if (problem) {
    say(problem, true);
    return refresh();
  }
  text.value = "";
  say(`Sent to ${bot.selectedOptions[0].text}`);
  setTimeout(() => quick.close(), 700);
});

refresh();
