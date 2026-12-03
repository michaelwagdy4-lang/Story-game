// ESLint rule: Rules of Hooks for member-expression hooks such as
// `trpc.content.saveStageCategoryLimits.useMutation()`.
//
// `react-hooks/rules-of-hooks` only treats `obj.useX()` as a hook when `obj` is
// PascalCase (`React.useState`). tRPC's React hooks hang off a lowercase proxy
// (`trpc.…`), so a tRPC hook placed after an early return passed lint and shipped
// as production React error #310. This rule closes that gap: inside a component
// or custom hook, a member call whose property starts with `use` + uppercase
// must run unconditionally, at the top level, before any early return.

const HOOK_NAME = /^use[A-Z0-9]/;
const COMPONENT_OR_HOOK = /^([A-Z]|use[A-Z0-9])/;

function functionName(fn) {
  if (fn.id?.name) return fn.id.name;
  const parent = fn.parent;
  if (parent?.type === "VariableDeclarator" && parent.id.type === "Identifier") return parent.id.name;
  if (parent?.type === "ExportDefaultDeclaration") return "Default";
  // forwardRef(function …) / memo(() => …)
  if (parent?.type === "CallExpression") {
    const decl = parent.parent;
    if (decl?.type === "VariableDeclarator" && decl.id.type === "Identifier") return decl.id.name;
    if (decl?.type === "ExportDefaultDeclaration") return "Default";
  }
  return null;
}

function isFunction(node) {
  return (
    node.type === "FunctionDeclaration" ||
    node.type === "FunctionExpression" ||
    node.type === "ArrowFunctionExpression"
  );
}

const CONDITIONAL = new Set([
  "IfStatement",
  "ConditionalExpression",
  "LogicalExpression",
  "SwitchCase",
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "WhileStatement",
  "DoWhileStatement",
  "TryStatement",
  "CatchClause",
]);

function containsReturn(node) {
  let found = false;
  const visit = current => {
    if (!current || found || typeof current.type !== "string") return;
    if (current.type === "ReturnStatement") {
      found = true;
      return;
    }
    if (isFunction(current)) return; // returns of nested callbacks do not count
    for (const key of Object.keys(current)) {
      if (key === "parent") continue;
      const value = current[key];
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value.type === "string") visit(value);
    }
  };
  visit(node);
  return found;
}

/** @type {import("eslint").Rule.RuleModule} */
export default {
  meta: {
    type: "problem",
    docs: { description: "Rules of Hooks for member-expression hooks (tRPC)" },
    schema: [],
    messages: {
      conditional:
        'Hook "{{name}}" is called conditionally or inside a nested function. Hooks must run in the same order on every render.',
      afterReturn:
        'Hook "{{name}}" is called after an early return. Move it above the first `return` (React error #310).',
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type !== "MemberExpression" || callee.computed) return;
        if (callee.property.type !== "Identifier" || !HOOK_NAME.test(callee.property.name)) return;
        // PascalCase objects (React.useState) are already covered upstream.
        let root = callee.object;
        while (root.type === "MemberExpression") root = root.object;
        if (root.type === "Identifier" && /^[A-Z]/.test(root.name)) return;

        const name = context.sourceCode.getText(callee);
        let child = node;
        let parent = node.parent;
        while (parent && !isFunction(parent)) {
          if (CONDITIONAL.has(parent.type)) {
            // `a ? useX() : …`, `if (…) useX()`, `a && useX()` are conditional;
            // the always-evaluated test / left operand is not.
            const alwaysRuns =
              parent.type === "LogicalExpression" ? parent.left === child : parent.test === child;
            if (!alwaysRuns) {
              context.report({ node, messageId: "conditional", data: { name } });
              return;
            }
          }
          child = parent;
          parent = parent.parent;
        }
        if (!parent) return; // module scope: not a hook call site we judge
        const owner = functionName(parent);
        if (!owner || !COMPONENT_OR_HOOK.test(owner)) {
          // A hook inside a callback (e.g. an event handler) of a component.
          let outer = parent.parent;
          while (outer && !isFunction(outer)) outer = outer.parent;
          if (outer && COMPONENT_OR_HOOK.test(functionName(outer) ?? "")) {
            context.report({ node, messageId: "conditional", data: { name } });
          }
          return;
        }
        if (parent.body.type !== "BlockStatement") return;
        const statements = parent.body.body;
        // `child` is the function body; find the top-level statement holding the call.
        let statement = node;
        while (statement.parent && statement.parent !== parent.body) statement = statement.parent;
        const index = statements.indexOf(statement);
        if (index <= 0) return;
        if (statements.slice(0, index).some(containsReturn)) {
          context.report({ node, messageId: "afterReturn", data: { name } });
        }
      },
    };
  },
};
