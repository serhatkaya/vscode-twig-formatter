const vscode = require("vscode");
const prettydiff = require("prettydiff");

const editor = vscode.workspace.getConfiguration("editor");
const config = vscode.workspace.getConfiguration("twig-formatter");

const prettier = require("prettier/standalone");
const babel = require("prettier/parser-babel");

// Read complete attributes so data-src and text inside quotes cannot be
// mistaken for src or type. Dynamic types may render non-JavaScript data.
function isInlineJavaScript(opening) {
  const attribute = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  const attrs = opening.slice(7, -1);
  let match;
  while ((match = attribute.exec(attrs))) {
    const name = match[1].toLowerCase();
    if (name === "src" || name.includes("{")) return false;
    if (name === "type") {
      const type = (match[2] || match[3] || match[4] || "").split(";")[0].trim();
      if (type && !/^(module|(text|application)\/(java|ecma)script)$/i.test(type)) return false;
    }
  }
  return true;
}

function formatScript({ block, opening, body, closing }, indent, tabWidth, useTabs, prefix) {
  if (!body.trim() || !isInlineJavaScript(opening)) return block;

  // Use expressions and standalone statements that the JS parser understands.
  // Inline control flow can change the grammar, so leave it alone.
  const twig = [];
  const masked = body.replace(/\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}|\{#[\s\S]*?#\}/g,
    (tag, offset) => {
      const expression = tag.startsWith("{{");
      if (!expression) {
        const before = body.slice(0, offset).split("\n").pop();
        const after = body.slice(offset + tag.length).split("\n", 1)[0];
        if (before.trim() || after.trim()) return tag;
      }
      const marker = prefix + twig.length + "x" + (expression ? "" : "();");
      twig.push({ marker, tag });
      return marker;
    });

  // Adding outer indentation inside a multiline literal changes its value.
  if (/\{[{%#]|\\\r?\n/.test(masked)) return block;
  const templates = masked.match(/\x60(?:\\.|[^\\\x60])*\x60/g) || [];
  if (templates.some(value => /[\r\n]/.test(value))) return block;

  let code;
  try {
    code = prettier.format(masked, {
      parser: "babel",
      plugins: [babel],
      embeddedLanguageFormatting: "off",
      tabWidth,
      useTabs,
      singleQuote: config.quoteConvert === "single",
      printWidth: config.wrap > 0 ? config.wrap : 80,
    }).trimEnd();
  } catch {
    return block;
  }

  const padding = indent + (useTabs ? "\t" : " ".repeat(tabWidth));
  code = code.replace(/^(?=.)/gm, padding);
  for (const { marker, tag } of twig) {
    if (!code.includes(marker)) return block;
    code = code.replace(marker, () => tag);
  }
  return opening + "\n" + code + "\n" + indent + closing;
}

const scriptBlock = /(<script(?=[\s>])(?:[^"'>]|"[^"]*"|'[^']*')*>)([\s\S]*?)(<\/script\s*>)/i;

/* PrettyDiff re-indents multiline values and can parse Twig as separate
 * attributes. Give it single-line tokens and restore the original bytes. */
function protectEmbeddedCode(source, tabWidth, useTabs) {
  let prefix = "twigfmt";
  while (source.includes(prefix)) prefix += "x";
  const values = [];
  const token = value => prefix + (values.push(value) - 1) + "x";

  const comment = /<!--[\s\S]*?-->|\{#[\s\S]*?#\}/;
  const attribute = /(\s[^\s"'=<>]+[\t ]*=[\t ]*)("[^"]*"|'[^']*')/;
  const embedded = new RegExp([comment, scriptBlock, attribute].map(re => re.source).join("|"), "gi");
  const masked = source.replace(embedded, (match, opening, body, closing, name, quoted) => {
    if (!opening && !name) return match;
    if (opening) {
      // Empty elements let PrettyDiff align adjacent scripts as sibling tags.
      const key = token({ block: match, opening, body, closing });
      return "<" + key + "></" + key + ">";
    }
    if (!/[\r\n]|\{[{%#]/.test(quoted)) return match;
    return name + quoted[0] + token(quoted) + quoted[0];
  });

  function restore(output) {
    const marker = prefix + "(\\d+)x";
    const element = "<" + marker + "(?:\\s*/>|>\\s*</" + prefix + "\\1x>)";
    const pattern = new RegExp(element + "|([\"'])" + marker + "\\2", "g");
    const seen = new Set();
    const result = output.replace(pattern, (match, scriptId, quote, attrId, offset) => {
      const id = scriptId === undefined ? attrId : scriptId;
      seen.add(id);
      const original = values[id];
      if (scriptId !== undefined) {
        const line = output.slice(output.lastIndexOf("\n", offset) + 1, offset);
        return formatScript(original, line.match(/^[\t ]*/)[0], tabWidth, useTabs, prefix);
      }
      const body = original.slice(1, -1);
      return body.includes(quote) ? original : quote + body + quote;
    });
    return seen.size === values.length ? result : source;
  }
  return { masked, restore };
}

function prettyDiff(document, range) {
  const result = [];
  let prettiedOutput = "";
  let options = prettydiff.options;

  let tabSize = editor.tabSize;
  let indentChar = " ";

  if (config.tabSize > 0) {
    tabSize = config.tabSize;
  }

  const tabWidth = Number.isInteger(tabSize) && tabSize > 0 ? tabSize : 4;
  if (config.indentStyle == "tab") {
    tabSize = 0;
    indentChar = "\t";
  }

  const { masked, restore } = protectEmbeddedCode(document.getText(range), tabWidth, indentChar === "\t");
  options.source = masked;
  options.mode = "beautify";
  options.language = "html";
  options.lexer = "markup";
  options.indent_char = indentChar;
  options.indent_size = tabSize;
  options.brace_line = config.braceLine;
  options.brace_padding = config.bracePadding;
  options.brace_style = config.braceStyle;
  options.braces = config.braces;
  options.comment_line = config.commentLine;
  options.comments = config.comments;
  options.compressed_css = config.compressedCss;
  options.correct = config.correct;
  options.cssInsertLines = config.cssInsertLines;
  options.else_line = config.elseLine;
  options.end_comma = config.endComma;
  options.force_attribute = config.forceAttribute;
  options.force_indent = config.forceIndent;
  options.format_array = config.formatArray;
  options.format_object = config.formatObject;
  options.function_name = config.functionName;
  options.indent_level = config.indentLevel;
  options.indent_char = indentChar;
  options.indent_size = tabSize;
  options.method_chain = config.methodChain;
  options.never_flatten = config.neverFlatten;
  options.new_line = config.newLine;
  options.no_case_indent = config.noCaseIndent;
  options.no_lead_zero = config.noLeadZero;
  options.object_sort = config.objectSort;
  options.preserve = config.preserve;
  options.preserve_comment = config.preserveComment;
  options.quote_convert = config.quoteConvert;
  options.space = config.space;
  options.space_close = config.spaceClose;
  options.tag_merge = config.tagMerge;
  options.tag_sort = config.tagSort;
  options.ternary_line = config.ternaryLine;
  options.unformatted = config.unformatted;
  options.variable_list = config.variableList;
  options.vertical = config.vertical;
  options.wrap = config.wrap;

  prettiedOutput = prettydiff();

  const modifiedSourceCode = restore(prettiedOutput);

  options.end = 0;
  options.start = 0;

  result.push(vscode.TextEdit.replace(range, modifiedSourceCode));
  return result;
}

function activate(context) {
  context.subscriptions.push(
    vscode.languages.registerDocumentFormattingEditProvider("twig", {
      provideDocumentFormattingEdits: function (document) {
        const start = new vscode.Position(0, 0);
        const end = new vscode.Position(
          document.lineCount - 1,
          document.lineAt(document.lineCount - 1).text.length
        );
        const rng = new vscode.Range(start, end);
        return prettyDiff(document, rng);
      },
    })
  );

  context.subscriptions.push(
    vscode.languages.registerDocumentRangeFormattingEditProvider("twig", {
      provideDocumentRangeFormattingEdits: function (document, range) {
        let end = range.end;

        if (end.character === 0) {
          end = end.translate(-1, Number.MAX_VALUE);
        } else {
          end = end.translate(0, Number.MAX_VALUE);
        }

        const rng = new vscode.Range(
          new vscode.Position(range.start.line, 0),
          end
        );
        return prettyDiff(document, rng);
      },
    })
  );
}

exports.activate = activate;
