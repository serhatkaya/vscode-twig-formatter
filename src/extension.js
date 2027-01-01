const vscode = require("vscode");
const prettydiff = require("prettydiff");

const editor = vscode.workspace.getConfiguration("editor");
const config = vscode.workspace.getConfiguration("twig-formatter");

/* PrettyDiff re-indents multiline values and can parse Twig as separate
 * attributes. Give it single-line tokens and restore the original bytes. */
function protectEmbeddedCode(source) {
  let prefix = "twigfmt";
  while (source.includes(prefix)) prefix += "x";
  const values = [];
  const token = value => prefix + (values.push(value) - 1) + "x";

  const script = /<script(?=[\s>])[^>]*>[\s\S]*?<\/script\s*>/;
  const attribute = /(\s[^\s"'=<>]+[\t ]*=[\t ]*)("[^"]*"|'[^']*')/;
  const embedded = new RegExp(script.source + "|" + attribute.source, "gi");
  const masked = source.replace(embedded, (match, name, quoted) => {
    if (!name) return "{#" + token(match) + "#}";
    if (!/[\r\n]|\{[{%#]/.test(quoted)) return match;
    return name + quoted[0] + token(quoted) + quoted[0];
  });

  function restore(output) {
    const marker = prefix + "(\\d+)x";
    const pattern = new RegExp("\\{#\\s*" + marker + "\\s*#\\}|([\"'])" + marker + "\\2", "g");
    const seen = new Set();
    const result = output.replace(pattern, (match, scriptId, quote, attrId) => {
      const id = scriptId === undefined ? attrId : scriptId;
      seen.add(id);
      const original = values[id];
      if (scriptId !== undefined) return original;
      const body = original.slice(1, -1);
      return body.includes(quote) ? original : quote + body + quote;
    });
    return seen.size === values.length ? result : source;
  }
  return { masked, restore };
}

function prettyDiff(document, range) {
  const result = [];
  if (config.formatting === false) {
    return result;
  }
  let prettiedOutput = "";
  let options = prettydiff.options;

  let tabSize = editor.tabSize;
  let indentChar = " ";

  if (config.tabSize > 0) {
    tabSize = config.tabSize;
  }

  if (config.indentStyle == "tab") {
    tabSize = 0;
    indentChar = "\t";
  }

  const { masked, restore } = protectEmbeddedCode(document.getText(range));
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
