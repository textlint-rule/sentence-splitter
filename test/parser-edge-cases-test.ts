import * as assert from "node:assert";
import { parse } from "@textlint/markdown-to-ast";
import type { TxtNode, TxtParagraphNode, TxtParentNode } from "@textlint/ast-node-types";
import {
    SentenceSplitterSyntax,
    split,
    splitAST,
    TxtParentNodeWithSentenceNode,
    TxtSentenceNode
} from "../src/sentence-splitter.js";

type Nodes = TxtParentNodeWithSentenceNode["children"];
const raws = (nodes: Nodes) => nodes.map((node) => node.raw);
const sentencesOf = (nodes: Nodes) =>
    nodes.filter((node): node is TxtSentenceNode => node.type === SentenceSplitterSyntax.Sentence);
/**
 * [type, raw, [type, raw] of children]
 */
const structure = (nodes: Nodes) =>
    nodes.map((node) => {
        return node.type === SentenceSplitterSyntax.Sentence
            ? [node.type, node.raw, node.children.map((child) => [child.type, child.raw])]
            : [node.type, node.raw];
    });

const findParagraph = (node: TxtNode): TxtParagraphNode =>
    node.type === "Paragraph" ? (node as TxtParagraphNode) : findParagraph((node as TxtParentNode).children[0]);

describe("numeric footnotes", () => {
    it("keeps trailing markers in the preceding sentence, including their pair contexts", () => {
        const nodes = split("A wiki[3] uses text.[4][5] It works,[6] too.");
        assert.deepStrictEqual(raws(nodes), ["A wiki[3] uses text.[4][5]", " ", "It works,[6] too."]);
        assert.deepStrictEqual(
            sentencesOf(nodes)[0].contexts.map((context) => context.range),
            [
                [6, 8],
                [20, 22],
                [23, 25]
            ]
        );
    });

    it("keeps the Markdown reference node and its source position", () => {
        const paragraph = parse("📝 文です。[4] 次です。\n\n[4]: #note").children[0] as TxtParagraphNode;
        const nodes = splitAST(paragraph).children;
        assert.deepStrictEqual(raws(nodes), ["📝 文です。[4]", " ", "次です。"]);
        const first = sentencesOf(nodes)[0];
        assert.strictEqual(first.children[2], paragraph.children[1]);
        assert.strictEqual(first.children[2].type, "LinkReference");
        assert.deepStrictEqual(first.range, [0, 10]);
    });

    it("does not take the leading ! of a Markdown image for punctuation before a footnote", () => {
        for (const first of ["Hello?", "文。"]) {
            const paragraph = parse(first + "![1] Next.\n\n[1]: #note").children[0] as TxtParagraphNode;
            const nodes = splitAST(paragraph).children;
            assert.deepStrictEqual(raws(nodes), [first, "![1] Next."]);
            assert.strictEqual(sentencesOf(nodes)[1].children[0], paragraph.children[1]);
        }
    });

    it("respects a list index after a footnote", () => {
        assert.deepStrictEqual(raws(split("See this.[1] 1. First item")), ["See this.[1]", " ", "1. First item"]);
    });

    it("keeps footnote nodes in the preceding sentence", () => {
        const cases: [string, string[]][] = [
            ["A guide.[^1] It works.", ["A guide.[^1]", " ", "It works."]],
            ["A guide.[^1][^1] It works.", ["A guide.[^1][^1]", " ", "It works."]],
            ["A guide[^1]. It works.", ["A guide[^1].", " ", "It works."]],
            ["文です。[^1]次です。", ["文です。[^1]", "次です。"]],
            ["Inline.^[a note. here] Next.", ["Inline.^[a note. here]", " ", "Next."]],
            ["In the U.S.A.[^1] My name.", ["In the U.S.A.[^1]", " ", "My name."]],
            ["Smith et al.[^1] showed it.", ["Smith et al.[^1] showed it."]],
            ["Read (this.[^1] too).", ["Read (this.[^1] too)."]]
        ];
        for (const [text, expected] of cases) {
            const paragraph = parse(text + "\n\n[^1]: note").children[0] as TxtParagraphNode;
            assert.deepStrictEqual(raws(splitAST(paragraph).children), expected);
        }
    });

    it("supports the lowercase type name of a footnote reference", () => {
        const paragraph = parse("First.\n\nA guide.[^1] It works.\n\n[^1]: note").children[1] as TxtParagraphNode;
        const children = paragraph.children.map((node) =>
            node.type === "Str" ? node : { ...node, type: "footnoteReference" }
        );
        const nodes = splitAST({ ...paragraph, children } as TxtParagraphNode).children;
        assert.deepStrictEqual(raws(nodes), ["A guide.[^1]", " ", "It works."]);
        assert.strictEqual(sentencesOf(nodes)[0].children[2], children[1]);
    });

    it("respects abbreviations, pairs and text following the marker", () => {
        for (const text of ["Ask Dr.[2] Lane.", "Read (this.[1] too).", "See it.[1](file) now.", "See it.[2]nd."]) {
            assert.deepStrictEqual(raws(split(text)), [text]);
        }
    });
});

// These expected values are the results of the previous parser implementation.
describe("parser edge cases", () => {
    describe("large text", () => {
        it("should split a text that has many sentences and pair marks", () => {
            const count = 200;
            const nodes = split("「a。」b。 ".repeat(count));
            const sentences = sentencesOf(nodes);
            // Sentence and WhiteSpace
            assert.strictEqual(nodes.length, count * 2);
            assert.strictEqual(sentences.length, count);
            sentences.forEach((sentence, index) => {
                const start = index * 7;
                assert.strictEqual(sentence.raw, "「a。」b。");
                assert.deepStrictEqual(sentence.range, [start, start + 6]);
                assert.deepStrictEqual(
                    sentence.contexts.map((context) => context.range),
                    [[start, start + 3]]
                );
            });
            const lastSentence = sentences[count - 1];
            assert.deepStrictEqual(lastSentence.loc, {
                start: { line: 1, column: 1393 },
                end: { line: 1, column: 1399 }
            });
        });
    });
    describe("pair marks", () => {
        it("should close the pair marks that are crossed", () => {
            const sentences = sentencesOf(split("a (b [c) d] e. f"));
            assert.deepStrictEqual(
                sentences.map((sentence) => [
                    sentence.raw,
                    sentence.contexts.map((context) => [context.pairMark.key, context.range])
                ]),
                [
                    [
                        "a (b [c) d] e.",
                        [
                            ["round bracket", [2, 7]],
                            ["angled bracket", [5, 10]]
                        ]
                    ],
                    ["f", []]
                ]
            );
        });
        it("should not split after a pair mark that is not closed", () => {
            const sentences = sentencesOf(split("彼は「これ。それ。あれ"));
            assert.deepStrictEqual(raws(sentences), ["彼は「これ。それ。あれ"]);
            assert.deepStrictEqual(sentences[0].contexts, []);
        });
    });
    describe("separators", () => {
        it("should include a period after other separator into Punctuation if a space follows the period", () => {
            assert.deepStrictEqual(structure(split("Hi?. Next")), [
                [
                    "Sentence",
                    "Hi?.",
                    [
                        ["Str", "Hi"],
                        ["Punctuation", "?."]
                    ]
                ],
                ["WhiteSpace", " "],
                ["Sentence", "Next", [["Str", "Next"]]]
            ]);
        });
        it("should not include a period after other separator if a space does not follow the period", () => {
            assert.deepStrictEqual(structure(split("Hi?.x")), [
                [
                    "Sentence",
                    "Hi?",
                    [
                        ["Str", "Hi"],
                        ["Punctuation", "?"]
                    ]
                ],
                ["Sentence", ".x", [["Str", ".x"]]]
            ]);
        });
        it("should put sequential separators into a Punctuation", () => {
            assert.deepStrictEqual(structure(split("Hi!?。 Next")), [
                [
                    "Sentence",
                    "Hi!?。",
                    [
                        ["Str", "Hi"],
                        ["Punctuation", "!?。"]
                    ]
                ],
                ["WhiteSpace", " "],
                ["Sentence", "Next", [["Str", "Next"]]]
            ]);
        });
        it("should return Punctuation without Sentence if the text is only a separator", () => {
            assert.deepStrictEqual(structure(split("。")), [["Punctuation", "。"]]);
        });
        it("should ignore a separator that is not a single character", () => {
            const options = { SeparatorParser: { separatorCharacters: ["。", "!!", ""] } };
            assert.deepStrictEqual(raws(split("A。B!!C", options)), ["A。", "B!!C"]);
        });
        it("should treat a new line separator as WhiteSpace in split, because new line is tested first", () => {
            const options = { SeparatorParser: { separatorCharacters: ["\n", "。"] } };
            assert.deepStrictEqual(structure(split("A\nB。C", options)), [
                [
                    "Sentence",
                    "A\nB。",
                    [
                        ["Str", "A"],
                        ["WhiteSpace", "\n"],
                        ["Str", "B"],
                        ["Punctuation", "。"]
                    ]
                ],
                ["Sentence", "C", [["Str", "C"]]]
            ]);
        });
        it("should close a Sentence by a new line separator in splitAST, and it is not a node", () => {
            const options = { SeparatorParser: { separatorCharacters: ["\n", "。"] } };
            const paragraph = parse("A\nB。C").children[0] as TxtParagraphNode;
            const nodes = splitAST(paragraph, options).children;
            assert.deepStrictEqual(structure(nodes), [
                ["Sentence", "A\n", [["Str", "A"]]],
                [
                    "Sentence",
                    "B。",
                    [
                        ["Str", "B"],
                        ["Punctuation", "。"]
                    ]
                ],
                ["Sentence", "C", [["Str", "C"]]]
            ]);
            assert.deepStrictEqual(
                nodes.map((node) => node.range),
                [
                    [0, 2],
                    [2, 4],
                    [4, 5]
                ]
            );
        });
    });
    describe("white spaces and lines", () => {
        it("should return WhiteSpace nodes out of Sentence", () => {
            const nodes = split(" \n A. \n");
            assert.deepStrictEqual(structure(nodes), [
                ["WhiteSpace", " "],
                ["WhiteSpace", "\n"],
                ["WhiteSpace", " "],
                [
                    "Sentence",
                    "A.",
                    [
                        ["Str", "A"],
                        ["Punctuation", "."]
                    ]
                ],
                ["WhiteSpace", " "],
                ["WhiteSpace", "\n"]
            ]);
            assert.deepStrictEqual(
                nodes.map((node) => node.range),
                [
                    [0, 1],
                    [1, 2],
                    [2, 3],
                    [3, 5],
                    [5, 6],
                    [6, 7]
                ]
            );
        });
        it("should count CRLF as a line break", () => {
            assert.deepStrictEqual(
                split("A.\r\nB.").map((node) => [node.raw, node.loc]),
                [
                    ["A.", { start: { line: 1, column: 0 }, end: { line: 1, column: 2 } }],
                    ["\r\n", { start: { line: 1, column: 2 }, end: { line: 2, column: 0 } }],
                    ["B.", { start: { line: 2, column: 0 }, end: { line: 2, column: 2 } }]
                ]
            );
        });
        it("should count U+2028 as a line break, but it is a white space in Str", () => {
            assert.deepStrictEqual(
                split("A. B. C").map((node) => [node.raw, node.loc]),
                [["A. B. C", { start: { line: 1, column: 0 }, end: { line: 2, column: 4 } }]]
            );
        });
    });
    describe("abbreviations", () => {
        it("should recognize an uppercase letter out of BMP: Capital <ABBR>. Capital", () => {
            // U+1D400 MATHEMATICAL BOLD CAPITAL A, U+1D401 MATHEMATICAL BOLD CAPITAL B
            assert.deepStrictEqual(raws(split("Did Albert \u{1D400}. \u{1D401}ob go. Yes.")), [
                "Did Albert \u{1D400}. \u{1D401}ob go.",
                " ",
                "Yes."
            ]);
        });
        it("should split after an abbreviation if the next word starts with an uppercase letter out of BMP", () => {
            assert.deepStrictEqual(raws(split("It is etc. \u{1D401}ob went. Yes.")), [
                "It is etc.",
                " ",
                "\u{1D401}ob went.",
                " ",
                "Yes."
            ]);
        });
        it("should not split after an abbreviation if the next word starts with a lowercase letter out of BMP", () => {
            // U+1D41A MATHEMATICAL BOLD SMALL A
            assert.deepStrictEqual(raws(split("It is etc. \u{1D41A}b went. Yes.")), [
                "It is etc. \u{1D41A}b went.",
                " ",
                "Yes."
            ]);
        });
        it("should split after a number if the previous character is CJK and the next word is capitalized", () => {
            assert.deepStrictEqual(raws(split("日本 55. Twenty people.")), ["日本 55.", " ", "Twenty people."]);
        });
        it("should not split after a number at the start of a line", () => {
            assert.deepStrictEqual(raws(split("  1. First item.\n 2. Second item.")), [
                "  ",
                "1. First item.",
                "\n",
                " ",
                "2. Second item."
            ]);
        });
        it("should not split after a number that follows the end of a sentence", () => {
            assert.deepStrictEqual(raws(split("The first item. 2. The second item.")), [
                "The first item.",
                " ",
                "2. The second item."
            ]);
        });
        it("should use the current words of the language even if words are added to the lists", () => {
            const language = {
                ABBREVIATIONS: ["Foo."],
                PREPOSITIVE_ABBREVIATIONS: [] as string[],
                EXCLAMATION_WORDS: [] as string[]
            };
            const options = { AbbrMarker: { language } };
            const text = "It is foo. bar. baz. Wow! is. SEÑOR. Lopez.";
            assert.deepStrictEqual(raws(split(text, options)), [
                "It is foo. bar.",
                " ",
                "baz.",
                " ",
                "Wow!",
                " ",
                "is.",
                " ",
                "SEÑOR.",
                " ",
                "Lopez."
            ]);
            language.ABBREVIATIONS.push("Bar.");
            language.EXCLAMATION_WORDS.push("Wow!");
            // It is compared without case sensitivity, and it works for non-ASCII words
            language.PREPOSITIVE_ABBREVIATIONS.push("Señor.");
            assert.deepStrictEqual(raws(split(text, options)), [
                "It is foo. bar. baz.",
                " ",
                "Wow! is.",
                " ",
                "SEÑOR. Lopez."
            ]);
        });
    });
    describe("children of the paragraph", () => {
        const paragraph = parse("First `code.` is here. Second one.").children[0] as TxtParagraphNode;
        it("keeps a punctuation run together across adjacent text nodes", () => {
            for (const suffix of [" Next.", "![1] Next.\n\n[1]: #note", "[1] Next.\n\n[1]: #note"]) {
                const input = parse("Hello?!?" + suffix).children[0] as TxtParagraphNode;
                const [str, ...rest] = input.children;
                const fragment = (start: number, end: number) => ({
                    ...str,
                    raw: str.raw.slice(start, end),
                    value: str.raw.slice(start, end),
                    range: [start, end],
                    loc: { start: { line: 1, column: start }, end: { line: 1, column: end } }
                });
                const children = [fragment(0, 6), fragment(6, 7), fragment(7, str.raw.length), ...rest];
                const result = splitAST({ ...input, children } as TxtParagraphNode);
                assert.deepStrictEqual(result, splitAST(input));
            }
        });
        it("should continue after a gap between children", () => {
            const [str, , rest] = paragraph.children;
            const nodes = splitAST({ ...paragraph, children: [str, rest] } as TxtParagraphNode).children;
            assert.deepStrictEqual(raws(nodes), ["First `code.` is here.", " ", "Second one."]);
        });
        it("should continue after the indent, or > of a block quote, before a node or after a hard line break", () => {
            // The parser does not create a node for them
            const cases: [string, string[]][] = [
                ["- See\n  `code` first. Second.", ["See\n  `code` first.", " ", "Second."]],
                ["First.  \n  Second. Third.", ["First.", "  \n", "Second.", " ", "Third."]],
                ["First\\\n  second. Third.", ["First\\\n  second.", " ", "Third."]],
                ["- 一つ目。  \n  二つ目。三つ目。", ["一つ目。", "  \n", "二つ目。", "三つ目。"]],
                ["> First.  \n> Second. Third.", ["First.", "  \n", "Second.", " ", "Third."]]
            ];
            for (const [text, expected] of cases) {
                assert.deepStrictEqual(raws(splitAST(findParagraph(parse(text))).children), expected);
            }
        });
        it("should not include the spaces of a hard line break into the preceding white space", () => {
            const input = parse("一つ目。\u3000  \n二つ目。").children[0] as TxtParagraphNode;
            assert.deepStrictEqual(raws(splitAST(input).children), ["一つ目。", "\u3000", "  \n", "二つ目。"]);
        });
        it("should return no node if the first child is before the paragraph", () => {
            const nodes = splitAST({ ...paragraph, range: [5, 39] } as TxtParagraphNode).children;
            assert.deepStrictEqual(nodes, []);
        });
    });
});
