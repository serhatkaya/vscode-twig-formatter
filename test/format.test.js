const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const vm = require("node:vm");

const properties = require("../package.json").contributes.configuration.properties;
const config = Object.fromEntries(
  Object.entries(properties).map(([key, value]) => [key.split(".")[1], value.default])
);
let provider, rangeProvider;
class Position {
  constructor(line, character) {
    this.line = line;
    this.character = character;
  }
}
const vscode = {
  Position,
  Range: class Range {
    constructor(start, end) {
      this.start = start;
      this.end = end;
    }
  },
  languages: {
    registerDocumentFormattingEditProvider(_, handler) { provider = handler; },
    registerDocumentRangeFormattingEditProvider(_, handler) { rangeProvider = handler; },
  },
  workspace: { getConfiguration: name => name === "editor" ? { tabSize: 4 } : config },
  TextEdit: { replace: (_, text) => text },
};
const extension = {};
const entry = require.resolve("../src/extension");
vm.runInNewContext(fs.readFileSync(entry, "utf8"), {
  exports: extension,
  require: name => name === "vscode" ? vscode : require(name),
});
extension.activate({ subscriptions: [] });

function format(source) {
  const lines = source.split("\n");
  return provider.provideDocumentFormattingEdits({
    getText: () => source,
    lineCount: lines.length,
    lineAt: i => ({ text: lines[i] }),
  })[0];
}

function checkSaves(source, ...fragments) {
  const first = format(source);
  for (const fragment of fragments) assert.ok(first.includes(fragment), first);
  let current = first;
  for (let i = 0; i < 5; i++) {
    current = format(current);
    assert.equal(current, first);
  }
}

test("preserves consecutive Twig attributes inside an if block", () => {
  const attrs = 'href="#" data-mid="{{ mod.mid }}" data-muid="{{ mod.muid }}"';
  checkSaves('{% if mod %}<a ' + attrs + '>link</a>{% endif %}', attrs);
});

test("preserves scripts across repeated saves", () => {
  const script = '<script>\n    if (x < y) foo("$&");\n</script>';
  checkSaves('<div>\n    ' + script + '\n</div>', script);
});

test("preserves multiline Alpine expressions", () => {
  const attr = 'x-data="{\n    open: false,\n    id: {{ id }}\n}"';
  checkSaves('<div><button ' + attr + '>Click</button></div>', attr);
});

test("handles quote conversion without breaking strings inside Twig", () => {
  config.quoteConvert = "single";
  try {
    checkSaves('<a data-mid="{{ mod.mid }}" title="{{ name|default(\'guest\') }}">x</a>',
      "data-mid='{{ mod.mid }}'", 'title="{{ name|default(\'guest\') }}"');
  } finally {
    config.quoteConvert = "none";
  }
});

test("keeps distinct scripts, replacement syntax and literal markers", () => {
  const a = '<script defer>console.log("$1 $&");</script>';
  const b = '<SCRIPT type="module">const x = "{{ id }}";</SCRIPT>';
  checkSaves('<div>twigfmt0x' + a + b + '</div>', 'twigfmt0x', a + b);
});

test("formats surrounding markup and preserves user comments", () => {
  const source = '<div><p>{{ label }}</p><script>run()</script>{#!-- user --!#}</div>';
  assert.match(format(source), /<div>\s+<p>/);
  checkSaves(source, '{#!-- user --!#}', '<script>run()</script>');
});

test("preserves multiline Alpine data without Twig", () => {
  const attr = 'x-data="{\n    open: false\n}"';
  checkSaves('<div><button ' + attr + '>Click</button></div>', attr);
});

test("range formatting protects scripts and attributes together", () => {
  const source = '<div data-id="{{ id }}"><script>run("$&")</script></div>';
  const range = { start: new Position(0, 0), end: { character: 1, translate: () => new Position(0, source.length) } };
  const edits = rangeProvider.provideDocumentRangeFormattingEdits({
    getText: selected => source.slice(selected.start.character, selected.end.character),
  }, range);
  assert.equal(edits[0], format(source));
  assert.ok(edits[0].includes('data-id="{{ id }}"'));
  assert.ok(edits[0].includes('<script>run("$&")</script>'));
});

test("both providers return no edits and skip prettydiff when formatting is false", () => {
  const source = "<div><p>{{ label }}</p></div>";
  const lines = source.split("\n");
  const document = {
    getText: () => source,
    lineCount: lines.length,
    lineAt: i => ({ text: lines[i] }),
  };
  const range = {
    start: new Position(0, 0),
    end: { character: source.length, translate: () => new Position(0, source.length) },
  };
  let calls = 0;
  const stubPrettyDiff = Object.assign(
    () => {
      calls++;
      return "<div>\n    <p>{{ label }}</p>\n</div>";
    },
    { options: {} }
  );
  const disabledConfig = { ...config, formatting: false };
  let docProvider, rngProvider;
  const stubVscode = {
    ...vscode,
    languages: {
      registerDocumentFormattingEditProvider(_, handler) { docProvider = handler; },
      registerDocumentRangeFormattingEditProvider(_, handler) { rngProvider = handler; },
    },
    workspace: { getConfiguration: name => name === "editor" ? { tabSize: 4 } : disabledConfig },
  };
  const ext = {};
  vm.runInNewContext(fs.readFileSync(entry, "utf8"), {
    exports: ext,
    require: name => name === "vscode" ? stubVscode : name === "prettydiff" ? stubPrettyDiff : require(name),
  });
  ext.activate({ subscriptions: [] });

  assert.deepEqual(Array.from(docProvider.provideDocumentFormattingEdits(document)), []);
  assert.deepEqual(Array.from(rngProvider.provideDocumentRangeFormattingEdits(document, range)), []);
  assert.equal(calls, 0);
});
