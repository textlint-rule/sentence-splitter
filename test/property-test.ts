import * as assert from "node:assert";
import * as fc from "fast-check";
import { parse } from "@textlint/markdown-to-ast";
import type { TxtNode, TxtParagraphNode, TxtStrNode } from "@textlint/ast-node-types";
import { StructuredSource } from "structured-source";
import { split, splitAST, TxtParentNodeWithSentenceNode, TxtSentenceNode } from "../src/sentence-splitter.js";

/*
 * Property-based tests.
 * They do not check where a sentence ends. They check the rules that the result should follow for any text.
 *
 * A failure prints the smallest text that breaks the rule, with `seed` and `path` for replaying it.
 * Add the text to the other test files with the expected result when you fix it.
 *
 * Run more texts: NUM_RUNS=100000 pnpm test --timeout 0 --grep "properties"
 */
const numRuns = Number(process.env.NUM_RUNS ?? 1000);
// fast-check v5 returns a promise. A test that does not wait for it always passes.
const check = <T>(arbitrary: fc.Arbitrary<T>, predicate: (value: T) => void) =>
    fc.assert(fc.property(arbitrary, predicate), { numRuns });

type Nodes = TxtParentNodeWithSentenceNode["children"];
type ResultNode = Nodes[number];
const isSentence = (node: ResultNode): node is TxtSentenceNode => node.type === "Sentence";
const leavesOf = (nodes: Nodes): ResultNode[] =>
    nodes.flatMap((node) => (isSentence(node) ? (node.children as ResultNode[]) : [node]));
const sentenceRangesOf = (nodes: Nodes) => nodes.filter(isSentence).map((node) => node.range);

// Random characters rarely make a sentence, so most of the text consists of the parts that the parser handles specially
const textPart = fc.oneof(
    {
        weight: 9,
        arbitrary: fc.constantFrom(
            ...["。", "．", ".", "?", "!", "？", "！"],
            ...[" ", "  ", "\n", "\r\n", "\u3000", "\u2028"],
            ...['"', "(", ")", "[", "]", "{", "}", "「", "」", "『", "』", "（", "）"],
            ...["[1]", "[2][3]", "1.", "12", "1.23", "U.S.A.", "Mr.", "etc.", "e.g.", "Yahoo!", "I."],
            ...["a", "A", "word", "Word", "É", "日本", "ア", "한", "😀", "𠮷", "𝐀", "\ud83d", "\udc00"]
        )
    },
    { weight: 1, arbitrary: fc.string({ unit: "binary", maxLength: 3 }) }
);
const markdownPart = fc.constantFrom(
    ...["  \n", "\\\n", "\n\n", "\n  ", "\n> ", "\n- ", "> ", "- ", "# "],
    ...["**", "*", "_", "`", "<b>", "&amp;", "\\", "![a](b)", "[a](b)", "[^1]", "\n\n[1]: /x\n\n", "\n\n[^1]: x\n\n"]
);
const joined = (part: fc.Arbitrary<string>) => fc.array(part, { maxLength: 15 }).map((parts) => parts.join(""));
const plainText = joined(textPart);
const markdownText = joined(fc.oneof(textPart, markdownPart));

const createParagraph = (text: string, cuts: number[] = []): TxtParagraphNode => {
    const source = new StructuredSource(text);
    const locate = (start: number, end: number) => ({
        raw: text.slice(start, end),
        range: [start, end] as [number, number],
        loc: source.rangeToLocation([start, end])
    });
    const boundaries = [...new Set([0, ...cuts.filter((cut) => cut < text.length), text.length])];
    boundaries.sort((a, b) => a - b);
    const children = boundaries.slice(1).map((end, i): TxtStrNode => {
        const located = locate(boundaries[i], end);
        return { type: "Str", value: located.raw, ...located };
    });
    return { type: "Paragraph", children, ...locate(0, text.length) };
};

const collectParagraphs = (node: TxtNode): TxtParagraphNode[] =>
    node.type === "Paragraph"
        ? [node as TxtParagraphNode]
        : ((node as { children?: TxtNode[] }).children ?? []).flatMap(collectParagraphs);

/**
 * The nodes cover the range without a gap and an overlap
 */
const assertCover = (text: string, nodes: readonly ResultNode[], start: number, end: number) => {
    let index = start;
    for (const node of nodes) {
        assert.ok(node.raw.length > 0, "a node is not empty");
        assert.strictEqual(node.range[0], index, "a node starts at the end of the previous node");
        assert.strictEqual(node.raw, text.slice(node.range[0], node.range[1]));
        index = node.range[1];
    }
    assert.strictEqual(index, end, "nodes continue until the end");
};
const assertCoverText = (text: string) => {
    const nodes = split(text);
    assertCover(text, nodes, 0, text.length);
    for (const node of nodes.filter(isSentence)) {
        assertCover(text, node.children as ResultNode[], node.range[0], node.range[1]);
    }
};

describe("properties", () => {
    describe("split", () => {
        it("keeps every character of the text", () => check(plainText, assertCoverText));

        it("keeps every character of all the texts up to 4 characters", () => {
            // The parser reads the class of a character, so one or two characters of each class are enough
            const characters = [
                "a",
                "A",
                "1",
                ".",
                "。",
                " ",
                "\n",
                "\r",
                "(",
                ")",
                "[",
                "]",
                '"',
                "あ",
                "\ud835",
                "\udc00"
            ];
            const visit = (text: string, rest: number) => {
                assertCoverText(text);
                if (rest > 0) {
                    characters.forEach((character) => visit(text + character, rest - 1));
                }
            };
            visit("", 4);
        });

        it("returns loc that is the position of range", () =>
            check(plainText, (text) => {
                const source = new StructuredSource(text);
                const nodes = split(text);
                const contexts = nodes.filter(isSentence).flatMap((node) => node.contexts);
                for (const { range, loc } of [...nodes, ...leavesOf(nodes), ...contexts]) {
                    assert.deepStrictEqual(loc, source.rangeToLocation([range[0], range[1]]));
                }
            }));

        it("returns contexts that are pair marks in the Sentence", () =>
            check(plainText, (text) => {
                for (const sentence of split(text).filter(isSentence)) {
                    for (const { range, pairMark } of sentence.contexts) {
                        assert.strictEqual(text[range[0]], pairMark.start);
                        assert.strictEqual(text[range[1]], pairMark.end);
                        assert.ok(sentence.range[0] <= range[0] && range[0] < range[1] && range[1] < sentence.range[1]);
                    }
                }
            }));

        it("does not split a Sentence again", () =>
            check(plainText, (text) => {
                for (const sentence of split(text).filter(isSentence)) {
                    assert.deepStrictEqual(sentenceRangesOf(split(sentence.raw)), [[0, sentence.raw.length]]);
                }
            }));

        it("does not depend on the previous calls", () =>
            // The parser reuses its buffers between calls
            check(fc.tuple(plainText, plainText), ([text, otherText]) => {
                const result = split(text);
                const copy = structuredClone(result);
                split(otherText);
                assert.deepStrictEqual(result, copy);
                assert.deepStrictEqual(split(text), copy);
            }));
    });

    describe("splitAST", () => {
        it("returns the same result as split for a Str node", () =>
            check(plainText, (text) => {
                assert.deepStrictEqual(splitAST(createParagraph(text)).children, split(text));
            }));

        it("returns the same sentences even if the text is divided into Str nodes", () =>
            check(fc.tuple(plainText, fc.array(fc.nat({ max: 40 }), { maxLength: 5 })), ([text, cuts]) => {
                const { children } = splitAST(createParagraph(text, cuts));
                assert.deepStrictEqual(sentenceRangesOf(children), sentenceRangesOf(split(text)));
            }));

        it("keeps every child of a Markdown paragraph", () =>
            check(markdownText, (text) => {
                for (const paragraph of collectParagraphs(parse(text) as TxtNode)) {
                    const nodes = splitAST(paragraph).children;
                    const leaves = leavesOf(nodes);
                    for (const list of [nodes, leaves]) {
                        list.slice(1).forEach((node, i) => {
                            assert.ok(list[i].range[1] <= node.range[0], "nodes are ordered and not overlapped");
                        });
                    }
                    for (const child of paragraph.children) {
                        const [start, end] = child.range;
                        const nodesInChild = leaves.filter(({ range }) => start <= range[0] && range[1] <= end);
                        if (child.type === "Str") {
                            assertCover(text, nodesInChild, start, end);
                        } else {
                            assert.deepStrictEqual(nodesInChild, [child]);
                            assert.strictEqual(nodesInChild[0], child);
                        }
                    }
                }
            }));
    });
});
