'use strict';
// Finds log calls (console, serverLog) that would write the text of a message, a note, a task or a search.
// A new one: log `len=${text.length}` or the id instead.
const { parse } = require('@babel/parser');

const LOGGER = /^(?:console|logger|log|serverLog|_serverLog|safeLog|safeServerLog)$/;
const TEXT = /^(?:text|message|content|title|query|preview|prompt|question|answer|reply|caption|transcript|formData|parsedBody|description|q|params|\w+(?:Text|Msg|Message|Title|Content|Preview|Query|Prompt|Reply|_text|_message|_title|_preview|_content))$/;
const OWN = /^(?:e|ex|er|err\w*|\w*Err|\w*Error|error|reason)\d?$/; // an exception speaks for itself
const FAILED = /^(?:errText|errorText|errMsg|retryText)$/; // the body of another server's failed answer

const nameOf = node => (node.type === 'Identifier' ? node.name : node.type === 'StringLiteral' ? node.value : '');
const root = node => { while (/^(?:Optional)?MemberExpression$/.test(node.type)) node = node.object; return nameOf(node); };

function texts(node, found) {
    if (!node || typeof node.type !== 'string') return;
    switch (node.type) {
        case 'Identifier': if (TEXT.test(node.name) && !FAILED.test(node.name)) found.push(node.name); return;
        case 'MemberExpression': case 'OptionalMemberExpression': {
            const name = nameOf(node.property);
            if (name === 'length' || OWN.test(root(node)) || (node.object.type.endsWith('MemberExpression') && OWN.test(nameOf(node.object.property)))) return;
            if (!node.computed && TEXT.test(name)) found.push(name);
            if (node.computed) texts(node.object, found);
            return;
        }
        case 'CallExpression': case 'OptionalCallExpression':
            if (/^(?:Optional)?MemberExpression$/.test(node.callee.type)) {
                if (nameOf(node.callee.object) === 'Object' || nameOf(node.callee.property) === 'map') return;
                texts(node.callee.object, found);
            }
            node.arguments.forEach(item => texts(item, found));
            return;
        case 'UnaryExpression': return;
        case 'BinaryExpression': if (node.operator !== '+') return; texts(node.left, found); texts(node.right, found); return;
        case 'ConditionalExpression': texts(node.consequent, found); texts(node.alternate, found); return;
        case 'LogicalExpression': texts(node.left, found); texts(node.right, found); return;
        case 'TemplateLiteral': node.expressions.forEach(item => texts(item, found)); return;
        case 'ObjectExpression': node.properties.forEach(item => texts(item.type === 'SpreadElement' ? item.argument : item.value, found)); return;
        case 'ArrayExpression': node.elements.forEach(item => item && texts(item, found)); return;
        default:
    }
}

module.exports = function loggedTexts(source) {
    const found = [];
    (function walk(node) {
        if (Array.isArray(node)) return node.forEach(walk);
        if (!node || typeof node.type !== 'string') return;
        if (/^(?:Optional)?CallExpression$/.test(node.type)) {
            const { callee } = node;
            const parts = callee.type.endsWith('MemberExpression') ? [callee.object, callee.object.property, callee.property] : [callee];
            if (parts.some(part => part && LOGGER.test(nameOf(part)))) {
                const names = [];
                node.arguments.forEach(item => texts(item, names));
                if (names.length) found.push({ line: node.loc.start.line, names });
            }
        }
        for (const key of Object.keys(node)) if (key !== 'loc') walk(node[key]);
    })(parse(source, { sourceType: 'unambiguous', allowReturnOutsideFunction: true, errorRecovery: true }).program);
    return found;
};
