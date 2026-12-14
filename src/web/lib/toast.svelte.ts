// One short confirmation at a time, bottom right; errors stay in the view that caused them.
class Toasts {
  text = $state("");
  tone = $state<"ok" | "bad">("ok");
  #timer: ReturnType<typeof setTimeout> | undefined;

  show(text: string, tone: "ok" | "bad" = "ok") {
    this.text = text;
    this.tone = tone;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => (this.text = ""), tone === "bad" ? 6000 : 2600);
  }
}

export const toast = new Toasts();
