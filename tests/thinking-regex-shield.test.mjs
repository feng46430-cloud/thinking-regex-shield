import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const indexCode = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');

function createHarness(stMock = null) {
    const timers = [];
    const sandbox = {
        window: {},
        console: { log() {}, warn() {}, error() {} },
        setInterval(fn, ms) {
            const id = { fn, ms, cleared: false };
            timers.push(id);
            return id;
        },
        clearInterval(id) {
            if (id) id.cleared = true;
        },
    };
    if (stMock) {
        sandbox.window.SillyTavern = stMock;
    }
    vm.createContext(sandbox);
    vm.runInContext(indexCode, sandbox);
    return {
        shield: sandbox.window.__thinkingRegexShield,
        window: sandbox.window,
        timers,
        reload() {
            vm.runInContext(indexCode, sandbox);
        },
    };
}

function runPipeline(shield, raw, regexFns = [], wrapInTextarea = false, ctx = {}) {
    let stage = shield.beforeRegexHook(raw, ctx);
    for (const fn of regexFns) {
        stage = fn(stage);
    }
    if (wrapInTextarea) {
        stage = stage.replace(
            /^([\s\S]*?<(think(?:ing)?)>)([\s\S]*?)(<\/\2>)/i,
            (_m, _o, _t, inner) => `<details><summary>Thought</summary><textarea readonly>${inner}</textarea></details>`,
        );
    }
    return shield.afterMarkdownHook(stage);
}

// ============================================================================
// Group 1: Closed <thinking> / <think> Pair Extraction & Greedy Nesting (16)
// ============================================================================
const closedTagVariants = [
    ['lowercase <thinking>', '<thinking>plan step 1</thinking>Body text'],
    ['lowercase <think>', '<think>short thought</think>Body text'],
    ['uppercase <THINKING>', '<THINKING>CAPS PLAN</THINKING>Reply'],
    ['mixed <Thinking>', '<Thinking>Mixed case</Thinking>Reply'],
    ['uppercase <THINK>', '<THINK>Caps think</THINK>Reply'],
    ['multiline thinking', '<thinking>\nline 1\nline 2\n</thinking>\nVisible paragraph'],
    ['leading whitespace before tag', '   \n\t<thinking>indented start</thinking>Out'],
    ['short prefix before tag (<=160 chars)', '[meta-note] <thinking>inner plan</thinking>Actual story'],
];

for (const [label, sample] of closedTagVariants) {
    test(`G1 · closed pair shields inner content: ${label}`, () => {
        const { shield } = createHarness();
        const mid = shield.beforeRegexHook(sample, {});
        assert.match(mid, /THSHIELDTOKEN\d+END/);
        const out = shield.afterMarkdownHook(mid);
        assert.doesNotMatch(out, /THSHIELDTOKEN/);
    });
}

test('G1 · empty <thinking></thinking> is left untouched without token allocation', () => {
    const { shield } = createHarness();
    const input = '<thinking></thinking>Visible text';
    assert.equal(shield.beforeRegexHook(input, {}), input);
});

test('G1 · empty <think></think> is left untouched', () => {
    const { shield } = createHarness();
    const input = '<think></think>Visible text';
    assert.equal(shield.beforeRegexHook(input, {}), input);
});

test('G1 · greedy match eats quoted inner </thinking> up to final closing tag', () => {
    const { shield } = createHarness();
    const input = '<thinking>Model says: do not output </thinking> prematurely!</thinking>Real output';
    const mid = shield.beforeRegexHook(input, {});
    assert.equal(mid.endsWith('</thinking>Real output'), true);
    assert.equal(mid.includes('prematurely'), false);
    const out = shield.afterMarkdownHook(mid);
    assert.equal(out.includes('do not output &lt;/thinking&gt; prematurely!'), true);
});

test('G1 · greedy match handles multiple nested </think> mentions inside <think>', () => {
    const { shield } = createHarness();
    const input = '<think>first </think> second </think> final</think>Done.';
    const mid = shield.beforeRegexHook(input, {});
    assert.equal(mid.includes('second'), false);
    assert.equal(mid.endsWith('</think>Done.'), true);
});

test('G1 · mismatched outer <thinking> and inner </think> still pairs outer tag properly', () => {
    const { shield } = createHarness();
    const input = '<thinking>discussing </think> tag</thinking>Story body';
    const mid = shield.beforeRegexHook(input, {});
    assert.equal(mid.includes('discussing'), false);
    assert.equal(mid.endsWith('</thinking>Story body'), true);
});

test('G1 · prefix at exact 160 chars before <thinking> still shields', () => {
    const { shield } = createHarness();
    const prefix = 'a'.repeat(160);
    const input = `${prefix}<thinking>secret</thinking>body`;
    const mid = shield.beforeRegexHook(input, {});
    assert.match(mid, /THSHIELDTOKEN1END/);
});

test('G1 · closed <thinking> after >160 chars prefix falls back or does not match CLOSED_PAIR_RE', () => {
    const { shield } = createHarness();
    const prefix = 'a'.repeat(180);
    // Note: CLOSED_ONLY_RE will catch up to </thinking> if present; verify no crash and clean restore
    const input = `${prefix}<thinking>late block</thinking>tail`;
    const mid = shield.beforeRegexHook(input, {});
    const out = shield.afterMarkdownHook(mid);
    assert.equal(out.includes('tail'), true);
});

test('G1 · preserves outer <thinking> and </thinking> tags verbatim during regex stage', () => {
    const { shield } = createHarness();
    const mid = shield.beforeRegexHook('<thinking>hidden</thinking>visible', {});
    assert.match(mid, /^<thinking>THSHIELDTOKEN\d+END<\/thinking>visible$/);
});

// ============================================================================
// Group 2: Prefill CLOSED_ONLY_RE Mode (Missing Opening Tag) (10)
// ============================================================================
const prefillCases = [
    ['standard prefill </thinking>', 'Step 1: check state\nStep 2: reply</thinking>\nHello there!'],
    ['prefill </think>', 'Quick reasoning without open tag</think>Direct answer'],
    ['uppercase </THINKING>', 'Prefilled reasoning</THINKING>Body'],
    ['mixed </Thinking>', 'Prefilled mixed</Thinking>Body'],
    ['prefill with HTML tags inside thought', 'Check <StatusPlaceHolderImpl/> & <UpdateVariable></thinking>Clean body'],
    ['prefill with multiple quoted </thinking>', 'First quote </thinking> real close</thinking>Final prose'],
    ['prefill with empty trailing prose', 'Only thoughts here</thinking>'],
    ['prefill with CRLF line breaks', 'Line A\r\nLine B</thinking>\r\nProse line'],
    ['prefill containing markdown symbols', '**bold** _italic_ `code`</thinking>Normal **bold**'],
    ['prefill containing JSON braces and quotes', '{"hp":100,"tag":"<danmu>"}</thinking>Scene text'],
];

for (const [label, sample] of prefillCases) {
    test(`G2 · prefill CLOSED_ONLY_RE shields & restores: ${label}`, () => {
        const { shield } = createHarness();
        const mid = shield.beforeRegexHook(sample, {});
        assert.match(mid, /^THSHIELDTOKEN\d+END<\/think(?:ing)?>/i);
        const out = shield.afterMarkdownHook(mid);
        assert.doesNotMatch(out, /THSHIELDTOKEN/);
    });
}

// ============================================================================
// Group 3: Live-Streaming Unclosed STREAMING_OPEN_RE Mode (10)
// ============================================================================
const streamingCases = [
    ['unclosed <thinking> single line', '<thinking>Still typing thought...'],
    ['unclosed <think> single line', '<think>Streaming partial reasoning...'],
    ['unclosed <THINKING> uppercase', '<THINKING>Streaming caps...'],
    ['unclosed multiline with <UpdateVariable>', '<thinking>Planning:\n<UpdateVariable>\n_.set("hp", 90)'],
    ['unclosed with short prefix', '  \n<thinking>stream chunk 1'],
    ['unclosed with <StatusPlaceHolderImpl/> mention', '<thinking>Remember <StatusPlaceHolderImpl/> at end'],
    ['unclosed with <danmu> mention', '<thinking>Drafting <danmu>wow</danmu>'],
    ['unclosed with partial angle bracket', '<thinking>Comparing a < b and c > d'],
    ['unclosed with 160-char prefix', `${'x'.repeat(160)}<thinking>streaming inner`],
    ['unclosed with code fences inside', '<thinking>```html\n<div>test</div>'],
];

for (const [label, sample] of streamingCases) {
    test(`G3 · live streaming STREAMING_OPEN_RE shields inner chunk: ${label}`, () => {
        const { shield } = createHarness();
        const mid = shield.beforeRegexHook(sample, {});
        assert.match(mid, /<think(?:ing)?>THSHIELDTOKEN\d+END$/i);
        const out = shield.afterMarkdownHook(mid);
        assert.doesNotMatch(out, /THSHIELDTOKEN/);
    });
}

// ============================================================================
// Group 4: Hostile Downstream Regex Immunity (14)
// ============================================================================
const hostileScenarios = [
    [
        'StatusPlaceHolderImpl regex only transforms body, not thinking',
        '<thinking>Do not trigger <StatusPlaceHolderImpl/> here</thinking>Body:\n<StatusPlaceHolderImpl/>',
        (s) => s.replace(/<StatusPlaceHolderImpl\/>/g, '<div class="hud">HUD_RENDERED</div>'),
        'HUD_RENDERED',
        '&lt;StatusPlaceHolderImpl/&gt;',
    ],
    [
        'UpdateVariable folding regex ignores mention inside thinking',
        '<thinking>Check <UpdateVariable> block</thinking><UpdateVariable>set x=1</UpdateVariable>',
        (s) => s.replace(/<UpdateVariable>[\s\S]*?<\/UpdateVariable>/g, '[VAR_FOLDED]'),
        '[VAR_FOLDED]',
        '&lt;UpdateVariable&gt;',
    ],
    [
        'Danmu player regex ignores <danmu> inside thinking',
        '<thinking>Plan <danmu>2333</danmu></thinking>Story<danmu>666</danmu>',
        (s) => s.replace(/<danmu>(.*?)<\/danmu>/g, '<span class="danmu">$1</span>'),
        '<span class="danmu">666</span>',
        '&lt;danmu&gt;2333&lt;/danmu&gt;',
    ],
    [
        'Frontend htm1fenge regex ignores tag inside thinking',
        '<thinking>Avoid <htm1fenge> leak</thinking><htm1fenge>card</htm1fenge>',
        (s) => s.replace(/<htm1fenge>(.*?)<\/htm1fenge>/g, '<iframe>$1</iframe>'),
        '<iframe>card</iframe>',
        '&lt;htm1fenge&gt;',
    ],
    [
        'Global keyword censor regex does not corrupt thinking analysis',
        '<thinking>Analyze keyword SECRET_TOKEN</thinking>Public SECRET_TOKEN',
        (s) => s.replace(/SECRET_TOKEN/g, '***'),
        'Public ***',
        'Analyze keyword SECRET_TOKEN',
    ],
    [
        'Markdown bold/italic converter does not touch snake_case in thinking',
        '<thinking>var_one_two_three</thinking>var_one_two_three',
        (s) => s.replace(/_([^_]+)_/g, '<em>$1</em>'),
        'var<em>one</em>two_three',
        'var_one_two_three',
    ],
    [
        'Quote styling regex only styles spoken dialogue in body',
        '<thinking>“Internal quote test”</thinking>“Spoken line”',
        (s) => s.replace(/“([^”]+)”/g, '<q>$1</q>'),
        '<q>Spoken line</q>',
        '“Internal quote test”',
    ],
];

for (const [label, input, regexFn, expectedBody, expectedThought] of hostileScenarios) {
    test(`G4 · hostile regex immunity (normal container): ${label}`, () => {
        const { shield } = createHarness();
        const out = runPipeline(shield, input, [regexFn], false);
        assert.equal(out.includes(expectedBody), true);
        assert.equal(out.includes(expectedThought), true);
    });

    test(`G4 · hostile regex immunity (<textarea> CoT beautifier): ${label}`, () => {
        const { shield } = createHarness();
        const out = runPipeline(shield, input, [regexFn], true);
        assert.equal(out.includes(expectedthoughtNormalize(expectedThought)), true);
    });
}

function expectedthoughtNormalize(s) {
    return s;
}

// ============================================================================
// Group 5: <textarea> vs Outside DOM Restoration & XSS Safety (12)
// ============================================================================
test('G5 · preserves raw LF newlines inside <textarea> without <br> injection', () => {
    const { shield } = createHarness();
    const out = runPipeline(shield, '<thinking>line1\nline2\nline3</thinking>Body', [], true);
    assert.match(out, /<textarea readonly>line1\nline2\nline3<\/textarea>/);
    assert.equal(out.includes('<br>'), false);
});

test('G5 · preserves raw CRLF newlines inside <textarea>', () => {
    const { shield } = createHarness();
    const out = runPipeline(shield, '<thinking>a\r\nb</thinking>Body', [], true);
    assert.match(out, /<textarea readonly>a\r\nb<\/textarea>/);
});

test('G5 · converts LF newlines to <br> outside <textarea>', () => {
    const { shield } = createHarness();
    const out = runPipeline(shield, '<thinking>line1\nline2</thinking>Body', [], false);
    assert.equal(out, '<thinking>line1<br>line2</thinking>Body');
});

test('G5 · converts CRLF newlines to <br> outside <textarea>', () => {
    const { shield } = createHarness();
    const out = runPipeline(shield, '<thinking>line1\r\nline2</thinking>Body', [], false);
    assert.equal(out, '<thinking>line1<br>line2</thinking>Body');
});

test('G5 · escapes <script> XSS vector outside <textarea>', () => {
    const { shield } = createHarness();
    const out = runPipeline(shield, '<thinking><script>alert(1)</script></thinking>Safe', [], false);
    assert.equal(out.includes('<script>'), false);
    assert.equal(out.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), true);
});

test('G5 · escapes </textarea> breakout attempt inside <textarea>', () => {
    const { shield } = createHarness();
    const out = runPipeline(shield, '<thinking></textarea><img src=x onerror=alert(1)></thinking>Safe', [], true);
    assert.equal(out.includes('<img src=x'), false);
    assert.equal(out.includes('&lt;/textarea&gt;&lt;img src=x onerror=alert(1)&gt;'), true);
});

test('G5 · escapes ampersands (&) accurately without double-escaping', () => {
    const { shield } = createHarness();
    const out = runPipeline(shield, '<thinking>A & B &amp; C</thinking>Body', [], false);
    assert.equal(out, '<thinking>A &amp; B &amp;amp; C</thinking>Body');
});

test('G5 · leaves unrelated <textarea> without shield token untouched', () => {
    const { shield } = createHarness();
    const mid = shield.beforeRegexHook('<thinking>secret</thinking><textarea>user box</textarea>', {});
    const out = shield.afterMarkdownHook(mid);
    assert.equal(out.includes('<textarea>user box</textarea>'), true);
});

test('G5 · deletes used token ID from stash so second afterMarkdownHook call is a no-op', () => {
    const { shield } = createHarness();
    const mid = shield.beforeRegexHook('<thinking>once</thinking>body', {});
    const first = shield.afterMarkdownHook(mid);
    const second = shield.afterMarkdownHook(mid);
    assert.equal(first, '<thinking>once</thinking>body');
    assert.match(second, /THSHIELDTOKEN\d+END/);
});

test('G5 · supports CoT beautifier duplicating token in both summary attribute and <textarea>', () => {
    const { shield } = createHarness();
    const mid = shield.beforeRegexHook('<thinking>dual\nline</thinking>body', {});
    const duplicated = mid.replace(
        /<thinking>(THSHIELDTOKEN\d+END)<\/thinking>/,
        '<div class="cot"><textarea>$1</textarea><div class="Mirror">$1</div></div>',
    );
    const out = shield.afterMarkdownHook(duplicated);
    assert.equal(out.includes('<textarea>dual\nline</textarea>'), true);
    assert.equal(out.includes('<div class="Mirror">dual<br>line</div>'), true);
});

test('G5 · handles attributes on <textarea class="cot-box" rows="6">', () => {
    const { shield } = createHarness();
    const mid = shield.beforeRegexHook('<thinking>attr\ntest</thinking>', {});
    const wrapped = mid.replace(/<thinking>(.*)<\/thinking>/, '<textarea class="cot-box" rows="6">$1</textarea>');
    const out = shield.afterMarkdownHook(wrapped);
    assert.equal(out, '<textarea class="cot-box" rows="6">attr\ntest</textarea>');
});

test('G5 · handles multiple sequential messages cleanly with incrementing IDs', () => {
    const { shield } = createHarness();
    for (let i = 1; i <= 5; i++) {
        const out = runPipeline(shield, `<thinking>turn ${i}</thinking>reply ${i}`);
        assert.equal(out, `<thinking>turn ${i}</thinking>reply ${i}`);
    }
});

// ============================================================================
// Group 6: Context & Input Type Guards (10)
// ============================================================================
test('G6 · ignores null input in beforeRegexHook', () => {
    const { shield } = createHarness();
    assert.equal(shield.beforeRegexHook(null, {}), null);
});

test('G6 · ignores undefined input in beforeRegexHook', () => {
    const { shield } = createHarness();
    assert.equal(shield.beforeRegexHook(undefined, {}), undefined);
});

test('G6 · ignores numeric input in beforeRegexHook', () => {
    const { shield } = createHarness();
    assert.equal(shield.beforeRegexHook(12345, {}), 12345);
});

test('G6 · ignores empty string in beforeRegexHook', () => {
    const { shield } = createHarness();
    assert.equal(shield.beforeRegexHook('', {}), '');
});

test('G6 · fast-paths plain message with no think tags', () => {
    const { shield } = createHarness();
    const msg = 'Just normal roleplay dialogue without any reasoning block.';
    assert.equal(shield.beforeRegexHook(msg, {}), msg);
});

test('G6 · skips user messages when ctx.isUser is true', () => {
    const { shield } = createHarness();
    const msg = '<thinking>user typed literal tag</thinking>hello';
    assert.equal(shield.beforeRegexHook(msg, { isUser: true }), msg);
});

test('G6 · skips system messages when ctx.isSystem is true', () => {
    const { shield } = createHarness();
    const msg = '<thinking>system log</thinking>info';
    assert.equal(shield.beforeRegexHook(msg, { isSystem: true }), msg);
});

test('G6 · skips native reasoning block when ctx.isReasoning is true', () => {
    const { shield } = createHarness();
    const msg = '<thinking>already isolated reasoning</thinking>';
    assert.equal(shield.beforeRegexHook(msg, { isReasoning: true }), msg);
});

test('G6 · afterMarkdownHook returns non-string input unchanged', () => {
    const { shield } = createHarness();
    assert.equal(shield.afterMarkdownHook(null), null);
});

test('G6 · afterMarkdownHook leaves fake token untouched when stash is empty', () => {
    const { shield } = createHarness();
    const fake = 'THSHIELDTOKEN999END';
    assert.equal(shield.afterMarkdownHook(fake), fake);
});

// ============================================================================
// Group 7: Hook Registration, Idempotency & 32-Entry Leak Fail-Safe (10)
// ============================================================================
test('G7 · registers BEFORE_REGEX@EARLIEST and AFTER_MARKDOWN@LATEST when SillyTavern is ready', () => {
    const calls = [];
    const stMock = {
        getContext: () => ({
            messageFormatter: {
                stage: { BEFORE_REGEX: 'before_regex', AFTER_MARKDOWN: 'after_md' },
                order: { EARLIEST: 1, LATEST: 999 },
                addHook(fn, opts) { calls.push({ fn, opts }); },
            },
        }),
    };
    const { shield, timers } = createHarness(stMock);
    assert.equal(calls.length, 2);
    assert.deepEqual({ ...calls[0].opts }, { stage: 'before_regex', order: 1 });
    assert.deepEqual({ ...calls[1].opts }, { stage: 'after_md', order: 999 });
    assert.equal(calls[0].fn, shield.beforeRegexHook);
    assert.equal(calls[1].fn, shield.afterMarkdownHook);
    assert.equal(timers.length, 0);
});

test('G7 · polls via setInterval when SillyTavern context is not yet initialized', () => {
    const { timers } = createHarness(null);
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms, 100);
    assert.equal(timers[0].cleared, false);
});

test('G7 · clears polling interval immediately once SillyTavern context becomes ready', () => {
    const h = createHarness(null);
    const calls = [];
    h.window.SillyTavern = {
        getContext: () => ({
            messageFormatter: {
                stage: { BEFORE_REGEX: 'B', AFTER_MARKDOWN: 'A' },
                order: { EARLIEST: 0, LATEST: 10 },
                addHook(fn, opts) { calls.push({ fn, opts }); },
            },
        }),
    };
    h.timers[0].fn();
    assert.equal(calls.length, 2);
    assert.equal(h.timers[0].cleared, true);
});

test('G7 · stops polling after 50 failed attempts without leaking interval', () => {
    const h = createHarness(null);
    for (let i = 0; i < 50; i++) {
        h.timers[0].fn();
    }
    assert.equal(h.timers[0].cleared, true);
});

test('G7 ·registerHooks returns false safely when getContext returns null', () => {
    const { shield } = createHarness({ getContext: () => null });
    assert.equal(shield.registerHooks(), false);
});

test('G7 · registerHooks returns false safely when messageFormatter is missing', () => {
    const { shield } = createHarness({ getContext: () => ({}) });
    assert.equal(shield.registerHooks(), false);
});

test('G7 · idempotent load guard prevents duplicate execution when script runs twice', () => {
    const calls = [];
    const stMock = {
        getContext: () => ({
            messageFormatter: {
                stage: { BEFORE_REGEX: 'B', AFTER_MARKDOWN: 'A' },
                order: { EARLIEST: 0, LATEST: 10 },
                addHook(fn, opts) { calls.push({ fn, opts }); },
            },
        }),
    };
    const h = createHarness(stMock);
    h.reload();
    assert.equal(calls.length, 2);
});

test('G7 · 32-entry fail-safe cap clears leaked stash if downstream hooks throw repeatedly', () => {
    const { shield } = createHarness();
    const firstMid = shield.beforeRegexHook('<thinking>leaked_1</thinking>a', {});
    for (let i = 2; i <= 34; i++) {
        shield.beforeRegexHook(`<thinking>leaked_${i}</thinking>a`, {});
    }
    // At 34th call (stash was 33 > 32), stash cleared before storing #34, so #1 is purged while #34 restores cleanly
    const purgedOut = shield.afterMarkdownHook(firstMid);
    assert.match(purgedOut, /THSHIELDTOKEN1END/);
    const latestMid = shield.beforeRegexHook('<thinking>fresh_35</thinking>ok', {});
    assert.equal(shield.afterMarkdownHook(latestMid), '<thinking>fresh_35</thinking>ok');
});

test('G7 · preserves unknown token ID if mixed with valid token ID in same string', () => {
    const { shield } = createHarness();
    const mid = shield.beforeRegexHook('<thinking>real</thinking> and THSHIELDTOKEN9999END', {});
    const out = shield.afterMarkdownHook(mid);
    assert.equal(out, '<thinking>real</thinking> and THSHIELDTOKEN9999END');
});

test('G7 · handles non-ASCII CJK, emoji, and math symbols inside thinking losslessly', () => {
    const { shield } = createHarness();
    const raw = '<thinking>推演：Δ=-32 ≤ 阈值，触发「返响」🌊 & <UpdateVariable></thinking>正文输出';
    const out = runPipeline(shield, raw, [], true);
    assert.equal(out.includes('推演：Δ=-32 ≤ 阈值，触发「返响」🌊 &amp; &lt;UpdateVariable&gt;'), true);
});
