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

test("indents nested scripts consistently across repeated saves", () => {
  const script = '<script>\n    if (x < y) foo("$&");\n</script>';
  checkSaves('<div>\n    ' + script + '\n</div>',
    '\n\t<script>\n\t\tif (x < y) foo("$&");\n\t</script>');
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
  checkSaves('<div>twigfmt0x' + a + b + '</div>', 'twigfmt0x',
    '<script defer>\n\tconsole.log("$1 $&");\n</script>',
    '<SCRIPT type="module">\n\t\tconst x = "{{ id }}";\n\t</SCRIPT>');
});

test("formats surrounding markup and preserves user comments", () => {
  const source = '<div><p>{{ label }}</p><script>run()</script>{#!-- user --!#}</div>';
  assert.match(format(source), /<div>\s+<p>/);
  checkSaves(source, '{#!-- user --!#}', '<script>\n\t\trun();\n\t</script>');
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
  assert.ok(edits[0].includes('<script>\n\t\trun("$&");\n\t</script>'));
});

test("formats the issue #4 example using configured spaces", () => {
  const previous = { ...config };
  try {
    Object.assign(config, { indentStyle: "space", tabSize: 2 });
    const source = '<script>const id={{ user.id|json_encode|raw }};if(id){console.log(id);}</script>';
    const expected = [
      "<script>",
      "  const id = {{ user.id|json_encode|raw }};",
      "  if (id) {",
      "    console.log(id);",
      "  }",
      "</script>",
    ].join("\n");
    checkSaves(source, expected);
  } finally {
    Object.assign(config, previous);
  }
});

test("formats modules and multiple scripts with quoted attributes", () => {
  const moduleTag = '<SCRIPT data-src="a > b" type=module>';
  checkSaves(moduleTag + 'export const x=1</SCRIPT><script type="text/javascript">f(1,2)</script>',
    moduleTag + '\n\texport const x = 1;\n</SCRIPT>',
    '<script type="text/javascript">\n\tf(1, 2);\n</script>');
});

test("preserves standalone Twig control tags and comments", () => {
  const source = '<script>\n{% if show %}\n{# note #}\ncall(1,2)\n{% endif %}\n</script>';
  checkSaves(source, '\t{% if show %}\n\t{# note #}\n\tcall(1, 2);\n\t{% endif %}');
});

test("leaves external scripts, data, and unsafe blocks alone and continues", () => {
  const skipped = [
    '<script src="app.js">x=1</script>',
    '<script TYPE="application/ld+json">{"a":1}</script>',
    '<script type="{{ type }}">x=1</script>',
    '<script>if(</script>',
    '<script>let x={% if a %}1{% else %}2{% endif %};</script>',
    '<script>const s=`one\ntwo`;</script>',
    '<script></script>',
    '<!-- <script>let x=1</script> -->',
  ];
  checkSaves([...skipped, '<script>let y=2</script>'].join('\n'), ...skipped, 'let y = 2;');
});

test("a second format never adds indentation to adjacent, nested scripts", () => {
  const previous = { ...config };
  try {
    for (const unit of ["\t", "  ", "    "]) {
      config.indentStyle = unit === "\t" ? "tab" : "space";
      config.tabSize = unit.length;
      const source = [
        "<div>",
        "    <script>if(a){f(1)}</script>",
        "    <script type=\"module\">export const y=2</script>",
        "</div>",
      ].join("\n");
      const expected = [
        "<div>",
        unit + "<script>",
        unit.repeat(2) + "if (a) {",
        unit.repeat(3) + "f(1);",
        unit.repeat(2) + "}",
        unit + "</script>",
        unit + '<script type="module">',
        unit.repeat(2) + "export const y = 2;",
        unit + "</script>",
        "</div>",
        "",
      ].join("\n");
      const first = format(source);
      assert.equal(first, expected);
      assert.equal(format(first), first);
      checkSaves(first, expected);
    }
  } finally {
    Object.assign(config, previous);
  }
});
