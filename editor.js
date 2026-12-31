// Small Python editor for the terminal drawer: a transparent textarea over the highlighted code.
// No dependency: highlighting comes from core.js; undo stays native thanks to insertText.
(function (root) {
  "use strict";

  const C = root.KenobiCore;
  const INDENT = 4;
  // What a quote opens, read as highlightCode (core.js) does: after « or » or « str », the r is no prefix. And a line
  // break that no file contains.
  const QUOTED = /#[^\n]*|\b(?:def|elif|for|if|or|str)\b|"""[\s\S]*?"""|'''[\s\S]*?'''|[fFrRbB]?"(?:\\.|[^"\\\n])*"|[fFrRbB]?'(?:\\.|[^'\\\n])*'/g;
  const HELD_BREAK = "\udfff";

  function create(host, { onChange = () => {}, onRun = () => {}, onSave = () => {}, label = "Code", placeholder = "" } = {}) {
    host.innerHTML = `
      <div class="editor-gutter" aria-hidden="true"><div class="editor-gutter-lines"></div></div>
      <div class="editor-surface">
        <pre class="editor-highlight" aria-hidden="true"><code></code></pre>
        <textarea class="editor-input" spellcheck="false" autocomplete="off" autocapitalize="off" autocorrect="off" wrap="off"></textarea>
      </div>`;
    const gutter = host.querySelector(".editor-gutter-lines");
    const surface = host.querySelector(".editor-surface");
    const code = host.querySelector(".editor-highlight code");
    const input = host.querySelector(".editor-input");
    // Error from the last run, drawn on its line (like an "error lens"): band, gutter mark and message.
    const errorBand = document.createElement("div");
    const errorNote = document.createElement("div");
    const ruler = document.createElement("span");
    errorBand.className = "editor-error-band";
    errorNote.className = "editor-error-note";
    ruler.className = "editor-ruler";
    errorBand.hidden = true;
    errorNote.hidden = true;
    ruler.setAttribute("aria-hidden", "true");
    ruler.textContent = "0".repeat(40);
    surface.insertBefore(errorBand, input);
    surface.insertBefore(errorNote, input);
    surface.appendChild(ruler);
    input.setAttribute("aria-label", label);
    input.placeholder = placeholder;
    let language = "python";
    // What is coloured on screen: { text, node }, a block per line, except a string on several lines, in one block.
    let blocks = [];
    let lineCount = 0;
    let activeLine = -1;
    let escaped = false;
    let diagnostic = null;
    let errorLine = null;
    let errorSpot = { x: 0, y: 0 };

    // Only the blocks that changed are coloured and laid out again: a key costs the same in a long file.
    function paint() {
      const texts = splitBlocks(input.value);
      const most = Math.min(texts.length, blocks.length);
      let head = 0;
      while (head < most && blocks[head].text === texts[head]) head += 1;
      let tail = 0;
      while (tail < most - head && blocks[blocks.length - 1 - tail].text === texts[texts.length - 1 - tail]) tail += 1;
      const kept = blocks.slice(blocks.length - tail);
      for (const { node } of blocks.slice(head, blocks.length - tail)) node.remove();
      const fresh = texts.slice(head, texts.length - tail).map((text) => {
        const node = document.createElement("span");
        node.innerHTML = `${language === "python" ? C.highlightCode(text, "python") : C.escapeHtml(text)}\n`;
        code.insertBefore(node, kept[0]?.node || null);
        return { text, node };
      });
      blocks = [...blocks.slice(0, head), ...fresh, ...kept];
      numberLines(input.value.split("\n").length);
      markActiveLine();
      placeDiagnostic();
      sync();
    }

    function splitBlocks(text) {
      if (language !== "python" || !/"""|'''/.test(text)) return text.split("\n");
      const hold = (string) => string.replace(/\n/g, HELD_BREAK);
      return text.replace(QUOTED, hold).split("\n").map((block) => block.split(HELD_BREAK).join("\n"));
    }

    function numberLines(count) {
      for (; lineCount > count; lineCount -= 1) gutter.lastElementChild.remove();
      for (; lineCount < count; lineCount += 1) {
        const number = document.createElement("span");
        number.textContent = String(lineCount + 1);
        gutter.appendChild(number);
      }
    }

    function metrics() {
      const style = getComputedStyle(input);
      return {
        lineHeight: parseFloat(style.lineHeight) || 20,
        top: parseFloat(style.paddingTop) || 0,
        left: parseFloat(style.paddingLeft) || 0,
        char: ruler.getBoundingClientRect().width / 40 || 8
      };
    }

    // Measured when the error is shown or the text size changes: the scroll then only moves it.
    function placeDiagnostic() {
      if (errorLine) {
        errorLine.classList.remove("is-error");
        errorLine.title = "";
      }
      errorLine = diagnostic ? gutter.children[diagnostic.line - 1] || null : null;
      errorBand.hidden = !errorLine;
      errorNote.hidden = !errorLine;
      if (!errorLine) return;
      errorLine.classList.add("is-error");
      errorLine.title = diagnostic.text;
      errorNote.textContent = diagnostic.text;
      const { lineHeight, top, left, char } = metrics();
      const columns = input.value.split("\n")[diagnostic.line - 1].replace(/\t/g, "    ").length;
      errorSpot = { x: left + (columns + 3) * char, y: top + (diagnostic.line - 1) * lineHeight };
      errorBand.style.height = `${lineHeight}px`;
      errorNote.style.height = `${lineHeight}px`;
      errorNote.style.lineHeight = `${lineHeight}px`;
    }

    function sync() {
      const { scrollTop, scrollLeft } = input;
      code.style.transform = `translate(${-scrollLeft}px, ${-scrollTop}px)`;
      gutter.style.transform = `translateY(${-scrollTop}px)`;
      if (!errorLine) return;
      errorBand.style.transform = `translateY(${errorSpot.y - scrollTop}px)`;
      errorNote.style.transform = `translate(${errorSpot.x - scrollLeft}px, ${errorSpot.y - scrollTop}px)`;
    }

    function markActiveLine() {
      const index = input.value.slice(0, input.selectionStart).split("\n").length - 1;
      if (index === activeLine) return;
      gutter.children[activeLine]?.classList.remove("is-active");
      gutter.children[index]?.classList.add("is-active");
      activeLine = index;
    }

    function changed() {
      diagnostic = null;
      paint();
      onChange(input.value);
    }

    // insertText keeps Ctrl+Z working; setRangeText is the fallback. A read-only editor is only written by the
    // caller that says so (replaceAll): setRangeText ignores readOnly, so a key must never get here.
    function replaceRange(start, end, text, { force = false } = {}) {
      if (input.readOnly && !force) return;
      input.focus();
      input.setSelectionRange(start, end);
      const done = text ? document.execCommand("insertText", false, text) : document.execCommand("delete");
      if (!done) {
        input.setRangeText(text, start, end, "end");
        changed();
      }
    }

    // lastIndexOf("\n", -1) reads the index as 0 and may find a newline at 0: position 0 starts the first line.
    function lineStart(value, position) {
      return position <= 0 ? 0 : value.lastIndexOf("\n", position - 1) + 1;
    }

    // The code of a line without its comment: a # inside a string does not start one.
    function withoutComment(line) {
      let quote = "";
      for (let index = 0; index < line.length; index += 1) {
        const char = line[index];
        if (quote) {
          if (char === "\\") index += 1;
          else if (char === quote) quote = "";
        } else if (char === "'" || char === '"') quote = char;
        else if (char === "#") return line.slice(0, index);
      }
      return line;
    }

    function lineBounds(start, end) {
      const value = input.value;
      const from = lineStart(value, start);
      const last = end > start && value[end - 1] === "\n" ? end - 1 : end;
      const stop = value.indexOf("\n", last);
      return [from, stop === -1 ? value.length : stop];
    }

    function indent() {
      const { selectionStart: start, selectionEnd: end, value } = input;
      if (start === end || !value.slice(start, end).includes("\n")) {
        const column = start - lineStart(value, start);
        replaceRange(start, end, " ".repeat(INDENT - (column % INDENT)));
        return;
      }
      const [from, to] = lineBounds(start, end);
      const lines = value.slice(from, to).split("\n");
      const text = lines.map((line) => (line ? " ".repeat(INDENT) + line : line)).join("\n");
      replaceRange(from, to, text);
      input.setSelectionRange(start + (lines[0] ? INDENT : 0), end + text.length - (to - from));
    }

    function dedent() {
      const { selectionStart: start, selectionEnd: end, value } = input;
      const [from, to] = lineBounds(start, end);
      let first = 0;
      let total = 0;
      const text = value.slice(from, to).split("\n").map((line, index) => {
        const count = Math.min(INDENT, line.match(/^ */)[0].length);
        if (index === 0) first = count;
        total += count;
        return line.slice(count);
      }).join("\n");
      if (!total) return;
      replaceRange(from, to, text);
      if (start === end) input.setSelectionRange(Math.max(from, start - first), Math.max(from, start - first));
      else input.setSelectionRange(Math.max(from, start - first), end - total);
    }

    function newline() {
      const { selectionStart: start, selectionEnd: end, value } = input;
      const before = value.slice(lineStart(value, start), start);
      let spaces = before.match(/^ */)[0];
      if (/:\s*$/.test(withoutComment(before))) spaces += " ".repeat(INDENT);
      replaceRange(start, end, `\n${spaces}`);
    }

    function softBackspace(event) {
      const { selectionStart: start, selectionEnd: end, value } = input;
      if (start !== end) return;
      const before = value.slice(lineStart(value, start), start);
      if (!before || /[^ ]/.test(before)) return;
      event.preventDefault();
      replaceRange(start - (before.length % INDENT || INDENT), start, "");
    }

    function toggleComment() {
      const { selectionStart: start, selectionEnd: end, value } = input;
      const [from, to] = lineBounds(start, end);
      const lines = value.slice(from, to).split("\n");
      const filled = lines.filter((line) => line.trim());
      if (!filled.length) return;
      const commented = filled.every((line) => /^\s*#/.test(line));
      const margin = Math.min(...filled.map((line) => line.match(/^ */)[0].length));
      const text = lines.map((line) => {
        if (!line.trim()) return line;
        return commented ? line.replace(/^(\s*)# ?/, "$1") : `${line.slice(0, margin)}# ${line.slice(margin)}`;
      }).join("\n");
      replaceRange(from, to, text);
      if (start === end) {
        const cursor = Math.max(from, start + text.length - (to - from));
        input.setSelectionRange(cursor, cursor);
      } else input.setSelectionRange(from, from + text.length);
    }

    input.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      const mod = event.ctrlKey || event.metaKey;
      if (input.readOnly) {
        // Nothing is typed, indented or commented; Tab keeps moving the focus. Only Run and Save keep answering.
        if (mod && event.key === "Enter") { event.preventDefault(); if (!event.repeat) onRun(); }
        else if (mod && event.key.toLowerCase() === "s") { event.preventDefault(); onSave(); }
        return;
      }
      if (event.key === "Escape") { escaped = true; return; }
      if (event.key === "Tab" && !mod && !event.altKey) {
        if (escaped) { escaped = false; return; }
        event.preventDefault();
        if (event.shiftKey) dedent();
        else indent();
        return;
      }
      escaped = false;
      if (mod && event.key === "Enter") { event.preventDefault(); if (!event.repeat) onRun(); return; }
      if (mod && event.key.toLowerCase() === "s") { event.preventDefault(); onSave(); return; }
      if (mod && event.key === "/") { event.preventDefault(); toggleComment(); return; }
      if (event.key === "Enter" && !mod && !event.shiftKey && !event.altKey) { event.preventDefault(); newline(); return; }
      if (event.key === "Backspace" && !mod && !event.altKey) softBackspace(event);
    });
    input.addEventListener("input", changed);
    input.addEventListener("scroll", sync);
    input.addEventListener("keyup", markActiveLine);
    input.addEventListener("pointerup", markActiveLine);
    paint();

    return {
      element: input,
      getValue: () => input.value,
      replaceSelection(text) {
        replaceRange(input.selectionStart, input.selectionEnd, text);
      },
      setValue(text, { keepPosition = false } = {}) {
        const position = [input.selectionStart, input.selectionEnd, input.scrollTop, input.scrollLeft];
        input.value = String(text ?? "");
        if (keepPosition) {
          const max = input.value.length;
          input.setSelectionRange(Math.min(position[0], max), Math.min(position[1], max));
          input.scrollTop = position[2];
          input.scrollLeft = position[3];
        } else {
          input.setSelectionRange(0, 0);
          input.scrollTop = 0;
          input.scrollLeft = 0;
        }
        paint();
      },
      // Replaces the whole file and keeps Ctrl+Z able to bring the previous version back.
      replaceAll(text) {
        input.focus();
        input.select();
        replaceRange(0, input.value.length, String(text ?? ""), { force: true });
        input.setSelectionRange(0, 0);
        input.scrollTop = 0;
        sync();
      },
      setLanguage(next) {
        if (next === language) return;
        language = next;
        for (const { node } of blocks) node.remove();
        blocks = [];
        paint();
      },
      setReadOnly(flag) {
        input.readOnly = Boolean(flag);
        host.classList.toggle("is-readonly", Boolean(flag));
      },
      // { line, text } from the last run, cleared at the next edit; null removes it.
      setDiagnostic(next) {
        diagnostic = next && Number.isInteger(next.line) ? { line: next.line, text: String(next.text || "") } : null;
        placeDiagnostic();
        sync();
      },
      goToLine(line) {
        const lines = input.value.split("\n");
        const index = Math.max(1, Math.min(Number(line) || 1, lines.length)) - 1;
        const start = lines.slice(0, index).reduce((sum, item) => sum + item.length + 1, 0);
        input.focus();
        input.setSelectionRange(start, start + lines[index].length);
        input.scrollTop = Math.max(0, index * metrics().lineHeight - input.clientHeight / 3);
        sync();
        markActiveLine();
      },
      focus() {
        input.focus();
      },
      // Another size of the text or of the editor: only the error has to be placed again.
      refresh() {
        placeDiagnostic();
        sync();
      }
    };
  }

  root.KenobiEditor = { create };
})(typeof globalThis !== "undefined" ? globalThis : this);
