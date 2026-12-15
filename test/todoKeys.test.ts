// Key presses on a to-do list, without a browser: the editor's own keymap run on an EditorState, the Markdown written
// after each step. What is on screen is what is saved, so a to-do's box never ends up as text in a line (QA R1-R3).
import assert from "node:assert/strict";
import { test } from "node:test";
import { EditorState, TextSelection } from "prosemirror-state";
import { parse, serialize } from "../client/editor/noteDocument.ts";
import { plugins } from "../client/editor/rules.ts";

const NOTE = "- [ ] alpha\n- [ ] beta\n  - [ ] nested\n  - [x] nested2\n    - [ ] deep\n- [x] gamma\n\nOutro.\n";

/** A state with the caret at the end (or start) of the first line that has the word `words`. */
const at = (text: string, words: string, where: "end" | "start" = "end") => {
  const doc = parse(text);
  let pos = -1;
  doc.descendants((n, p) => {
    if (pos < 0 && n.isTextblock && n.textContent.trim().split(/\s+/).includes(words))
      pos = where === "end" ? p + 1 + n.content.size : p + 1;
    return pos < 0;
  });
  assert.ok(pos >= 0, words);
  return EditorState.create({ doc, plugins: plugins(), selection: TextSelection.create(doc, pos) });
};

const mac = process.platform === "darwin"; // ProseMirror's Mod is Cmd there, as in the app
/** Presses `keys` and returns the state: a key name (Enter, Mod-z), or one character, typed. As in a browser, a key no
 *  command takes (Delete in the middle of words) is the browser's own, which this leaves out. */
const press = (state: EditorState, ...keys: string[]) => {
  for (const key of keys) {
    let next = state;
    const view = {
      get state() {
        return next;
      },
      dispatch: (tr: import("prosemirror-state").Transaction) => {
        next = next.apply(tr);
      },
      composing: false,
      endOfTextblock: (dir: string) => {
        const { $head } = next.selection;
        return dir === "forward" ? $head.parentOffset === $head.parent.content.size : $head.parentOffset === 0;
      },
    } as unknown as import("prosemirror-view").EditorView;
    if (key.length === 1) {
      const { from, to } = next.selection;
      const typed = next.plugins.some((p) => p.props.handleTextInput?.call(p, view, from, to, key, () => next.tr));
      if (!typed) view.dispatch(next.tr.insertText(key, from, to));
    } else {
      const mod = key.startsWith("Mod-"),
        name = mod ? key.slice(4) : key;
      const event = {
        type: "keydown",
        key: name,
        keyCode: 0,
        ctrlKey: mod && !mac,
        metaKey: mod && mac,
        altKey: false,
        shiftKey: false,
      };
      const done = next.plugins.some((p) => p.props.handleKeyDown?.call(p, view, event as unknown as KeyboardEvent));
      assert.ok(done || key === "Delete" || key === "Backspace", `${key} handled`);
    }
    state = next;
  }
  return state;
};
const md = (state: EditorState) => serialize(state.doc);

/** The boxes drawn (a `[ ]` lit node anywhere) and the to-dos a Markdown reader sees in the saved file: the same. */
const boxes = (state: EditorState) => {
  let n = 0;
  state.doc.descendants((x) => {
    if (x.type.name === "lit" && /^\[[ xX]\]$/.test(x.attrs.src as string)) n++;
  });
  return n;
};
const todos = (text: string) => (text.match(/^ *[-*+] \[[ xX]\] /gm) ?? []).length;
/** Saved, read back: the same note, and every box drawn is a to-do in the file (never `[ ] X` as text). */
const kept = (state: EditorState) => {
  const text = md(state);
  assert.equal(md(EditorState.create({ doc: parse(text) })), text, "the file reads back as it was written");
  assert.equal(boxes(state), todos(text), `every box is a to-do in the file:\n${text}`);
  assert.doesNotMatch(text, /^ *\[[ xX]\]/m, "no box opens a line outside a list item");
  return text;
};

test("Enter twice on an empty nested to-do with one after it: lifted, still a to-do, the ones after under it (QA R2)", () => {
  const s = press(at(NOTE, "nested"), "Enter", "Enter", "X");
  assert.equal(
    kept(s),
    "- [ ] alpha\n- [ ] beta\n  - [ ] nested\n- [ ] X\n  - [x] nested2\n    - [ ] deep\n- [x] gamma\n\nOutro.\n",
  );
  // the last one in its list is lifted as before (QA L1)
  assert.equal(
    kept(press(at(NOTE, "deep"), "Enter", "Enter", "Z")),
    NOTE.replace("    - [ ] deep\n", "    - [ ] deep\n  - [ ] Z\n"),
  );
  // a top-level one ends the list, its box gone
  assert.equal(kept(press(at(NOTE, "gamma"), "Enter", "Enter", "Y")), NOTE.replace("\nOutro.", "\nY\n\nOutro."));
});

test("Delete at the end of a to-do before a to-do: the words join, the box goes, the ones under it stay (QA R1)", () => {
  const cases: [string, string][] = [
    ["alpha", "- [ ] alphaXbeta\n  - [ ] nested\n  - [x] nested2\n    - [ ] deep\n- [x] gamma\n\nOutro.\n"],
    ["beta", "- [ ] alpha\n- [ ] betaXnested\n  - [x] nested2\n    - [ ] deep\n- [x] gamma\n\nOutro.\n"],
    ["nested", "- [ ] alpha\n- [ ] beta\n  - [ ] nestedXnested2\n    - [ ] deep\n- [x] gamma\n\nOutro.\n"],
    ["nested2", "- [ ] alpha\n- [ ] beta\n  - [ ] nested\n  - [x] nested2Xdeep\n- [x] gamma\n\nOutro.\n"],
    ["deep", "- [ ] alpha\n- [ ] beta\n  - [ ] nested\n  - [x] nested2\n    - [ ] deepXgamma\n\nOutro.\n"],
  ];
  for (const [line, want] of cases) assert.equal(kept(press(at(NOTE, line), "Delete", "X")), want, line);
  // Enter on a to-do, then Delete: the next to-do comes up into the new one
  assert.equal(kept(press(at(NOTE, "alpha"), "Enter", "Delete", "X")), NOTE.replace("- [ ] beta", "- [ ] Xbeta"));
  // one Ctrl Z takes it back
  assert.equal(kept(press(press(at(NOTE, "alpha"), "Delete"), "Mod-z")), NOTE);
});

test("Enter then Backspace on a to-do with children: the new to-do goes, the caret back on its line (QA R3)", () => {
  const s = press(at(NOTE, "nested2"), "Enter");
  assert.equal(kept(s), NOTE.replace("  - [x] nested2\n", "  - [x] nested2\n  - [ ] \n"));
  assert.equal(kept(press(s, "Backspace", "X")), NOTE.replace("nested2", "nested2X"));
  // and Enter twice there lifts it, a to-do, with what it holds
  assert.equal(
    kept(press(s, "Enter", "Y")),
    "- [ ] alpha\n- [ ] beta\n  - [ ] nested\n  - [x] nested2\n- [ ] Y\n  - [ ] deep\n- [x] gamma\n\nOutro.\n",
  );
  // the empty to-do Enter makes on a line with no children still goes with one Backspace (QA M7)
  assert.equal(kept(press(at(NOTE, "alpha"), "Enter", "Backspace", "X")), NOTE.replace("alpha", "alphaX"));
});

test("Backspace after a to-do list, Delete before a box, Tab on a to-do with children (the QA nits)", () => {
  // Backspace at the start of the paragraph after the list: its words join the last to-do's (not `- Outro.`)
  assert.equal(
    kept(press(at(NOTE, "Outro.", "start"), "Backspace", "X")),
    NOTE.replace("- [x] gamma\n\nOutro.", "- [x] gammaXOutro."),
  );
  // Backspace twice at the start of a top-level to-do: plain text first, then joined to the to-do above (not `- beta`)
  const once = press(at(NOTE, "beta", "start"), "Backspace");
  assert.match(kept(once), /^- \[ \] alpha\n\nbeta\n/);
  assert.match(kept(press(once, "Backspace", "X")), /^- \[ \] alphaXbeta\n- \[ \] nested\n/);
  // Delete before a box: the box goes with its space, a plain item (not `- X alpha`)
  assert.equal(kept(press(at(NOTE, "alpha", "start"), "Delete", "X")), NOTE.replace("- [ ] alpha", "- Xalpha"));
  // Tab at the start of a to-do with children: nested, and the list stays tight (no blank line before its children)
  assert.equal(
    kept(press(at(NOTE, "beta", "start"), "Tab")),
    "- [ ] alpha\n  - [ ] beta\n    - [ ] nested\n    - [x] nested2\n      - [ ] deep\n- [x] gamma\n\nOutro.\n",
  );
  assert.equal(
    kept(press(at(NOTE, "nested2", "start"), "Tab")),
    NOTE.replace("  - [x] nested2\n    - [ ] deep", "    - [x] nested2\n      - [ ] deep"),
  );
});
