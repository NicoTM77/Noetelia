// Sinks the web application must never use (docs/SECURITY.md §4.3.1 item 1, SEC-P4): content
// reaches the DOM only through text nodes and fixed element/attribute names, so the enforced CSP
// is the second line of defence, not the first. The list is a syntactic gate for the common
// spellings (dotted, bracketed, `window.`-qualified, template-literal names); it cannot follow
// aliases or dynamically built names, which the CSP refuses at run time and review covers.
// Imported by eslint.config.js and proved by scripts/eslint-web-sinks.test.js.

const SPEC = '(SECURITY.md §4.3.1)';

/**
 * Selector fragments (esquery) that match a node whose member `path` has the given property
 * name: `.name`, `['name']` or a template literal `[`name`]`. `pattern` is an esquery value.
 */
function member(path, pattern) {
  return [
    `[${path}.computed=false][${path}.property.name=${pattern}]`,
    `[${path}.computed=true][${path}.property.value=${pattern}]`,
    `[${path}.computed=true][${path}.property.quasis.0.value.cooked=${pattern}]`,
  ];
}

/** `:matches(...)` over the alternatives of `member`. */
const calleeNamed = (pattern) =>
  `:matches(${[`[callee.name=${pattern}]`, ...member('callee', pattern)].join(', ')})`;

const memberCalleeNamed = (pattern) => `:matches(${member('callee', pattern).join(', ')})`;

const argumentValue = (index, pattern) =>
  `:matches([arguments.${index}.value=${pattern}], [arguments.${index}.quasis.0.value.cooked=${pattern}])`;

const ON_STYLE_SRCDOC = '/^(style|srcdoc|on.*)$/i';

export const webSinkRestrictions = [
  {
    selector: `AssignmentExpression:matches(${member('left', '/^(innerHTML|outerHTML|srcdoc)$/').join(', ')})`,
    message: `Markup sink: build elements with createElement/textContent ${SPEC}.`,
  },
  {
    selector: `CallExpression${memberCalleeNamed('/^(insertAdjacentHTML|createContextualFragment|setHTMLUnsafe|parseHTMLUnsafe)$/')}`,
    message: `Markup-parsing sink: build elements with createElement/textContent ${SPEC}.`,
  },
  {
    selector: "Identifier[name='DOMParser']",
    message: `Markup-parsing sink: DOMParser is not allowed ${SPEC}.`,
  },
  {
    selector: `CallExpression${memberCalleeNamed('/^(write|writeln)$/')}:matches([callee.object.name='document'], [callee.object.property.name='document'], [callee.object.property.value='document'])`,
    message: `Markup sink: document.write is not allowed ${SPEC}.`,
  },
  {
    selector: 'JSXAttribute[name.name=/^(dangerouslySetInnerHTML|srcDoc)$/]',
    message: `Markup sink: dangerouslySetInnerHTML and srcDoc are not allowed ${SPEC}.`,
  },
  {
    selector: `CallExpression${memberCalleeNamed("'renderToString'")}[callee.object.name='katex'], ImportDeclaration[source.value='katex'] > ImportSpecifier[imported.name='renderToString']`,
    message: `KaTeX HTML strings carry style attributes and need a markup sink: use katex.render ${SPEC}.`,
  },
  {
    selector: `CallExpression${memberCalleeNamed('/^setAttribute$/')}${argumentValue(0, ON_STYLE_SRCDOC)}, CallExpression${memberCalleeNamed('/^setAttributeNS$/')}${argumentValue(1, ON_STYLE_SRCDOC)}`,
    message: `style, srcdoc and on* attributes are refused by the CSP: use classes or the CSSOM ${SPEC}.`,
  },
  {
    selector: `:matches(CallExpression, NewExpression)${calleeNamed('/^(eval|Function)$/')}`,
    message: `Dynamic code evaluation is refused by the CSP ${SPEC}.`,
  },
  {
    selector: `CallExpression${calleeNamed('/^(setTimeout|setInterval)$/')}[arguments.0.type=/^(Literal|TemplateLiteral|BinaryExpression)$/]`,
    message: `String timers evaluate code and are refused by the CSP ${SPEC}.`,
  },
];
