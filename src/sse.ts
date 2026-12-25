/** Incremental Server-Sent Events parser: feed text chunks, get complete events back. */
export class SSEParser {
  #buf = "";
  #event = "";
  #data: string[] = [];
  #id = "";
  push(chunk: string): { event: string; data: string; id: string }[] {
    this.#buf += chunk;
    const out: { event: string; data: string; id: string }[] = [];
    for (let nl = this.#buf.search(/\r?\n/); nl >= 0; nl = this.#buf.search(/\r?\n/)) {
      const line = this.#buf.slice(0, nl);
      this.#buf = this.#buf.slice(nl + (this.#buf[nl] === "\r" ? 2 : 1));
      if (line === "") {
        if (this.#data.length)
          out.push({ event: this.#event || "message", data: this.#data.join("\n"), id: this.#id });
        this.#event = "";
        this.#data = [];
        continue;
      }
      if (line.startsWith(":")) continue;
      const i = line.indexOf(":");
      const field = i < 0 ? line : line.slice(0, i);
      const value = i < 0 ? "" : line.slice(i + 1).replace(/^ /, "");
      if (field === "event") this.#event = value;
      else if (field === "data") this.#data.push(value);
      else if (field === "id") this.#id = value;
    }
    return out;
  }
}
