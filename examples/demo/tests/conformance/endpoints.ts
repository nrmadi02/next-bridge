import type { Samples } from "./generate";
import { raw } from "./slots";

// What the generated validators do not say about the routes in app/api/conformance. This is written by hand,
// from the design and not from the validators. So a check that gets lost in the codegen is noticed.

/**
 * What only the server reports, by the pattern of the path. Everything else has to come from the browser too.
 * A rule is written as in the message of Go.
 * - "content": the content of a time, a `[]byte`, or a `TextUnmarshaler`, or a number in an `any` that is too
 *   large for a float64. It is part of decoding, so Go stops there and does not run any rule.
 * - "json.Number": the same, but for any value, also null. It can be a number or a text.
 * - "nil: ...": a rule on a nil pointer, which always fails without "omitempty" in front of it.
 * - "email": an address that has an "@", but is not valid. Anything else must come from the browser.
 */
export type LeftToServer = Record<string, readonly string[]>;

export type Endpoint = {
  /** Valid values for the places that the validators say too little about. */
  samples: Samples;
  /** Wrong values that random changes would rarely find, most of them only for the server. */
  broken?: Samples;
  leftToServer: LeftToServer;
};

const TIMES = ["2024-02-29T12:00:00Z", "0001-01-01T00:00:00Z", "2024-01-01T00:00:00.123+07:00", new Date(0)];
const BYTES = ["", "YQ==", "YWJj"];
const LEVELS = ["low", "high"];

export const endpoints: Record<string, Endpoint> = {
  kinds: {
    samples: {
      // In Go, a []uint8 is a []byte.
      "body.uint8.list": ["", "AgME"],
      "body.uint8.choice.list": ["", "ARY="],
    },
    broken: {
      "body.uint8.list": ["AQE=", "?"],
      "body.uint8.choice.list": ["AQEBAQ==", "Ag==", "?"],
    },
    leftToServer: {
      "body.uint8.list": ["content"],
      "body.uint8.list.*": ["min=2"],
      "body.uint8.choice.list": ["content", "max=3"],
      "body.uint8.choice.list.*": ["oneof=1 22"],
    },
  },

  texts: {
    samples: {
      "body.before": ["abc", "abc123"],
      "body.behind": ["abc", "abc123"],
      "body.between": ["ab", "a😀", "abcd"],
      "body.required": ["a", "😀😀😀😀"],
      "body.anyOf": ["", "abc", "1234"],
      "body.quoted": ['"abc"', '"\\ud83d\\ude00ab"', '"\\u0061bc"', ' "abc"'.trim()],
      "body.nilFails": ["abc"],
      "body.omitzero": ["", "abc"],
    },
    broken: {
      "body.email": ["a@b", "@"],
      "body.longEmail": ["a@b", "@"],
      "body.uuidOrEmail": ["a@b"],
      "body.emails.*": ["@"],
      "body.required": [""],
      "body.quoted": ['""', '"ab"'],
      "body.nilFails": [null],
      "body.anyOf": ["-"],
    },
    leftToServer: {
      "body.email": ["email"],
      "body.longEmail": ["email"],
      "body.uuidOrEmail": ["email"],
      "body.emails.*": ["email"],
      "body.before": ["alphanum"],
      "body.behind": ["alphanum"],
      "body.between": ["startswith=a"],
      "body.required": ["required"],
      "body.anyOf": ["len=0|alphanum"],
      "body.quoted": ["min=3"], // a JSON string inside a string
      "body.nilFails": ["nil: min=3"],
      "body.omitzero": ["min=3"],
    },
  },

  numbers: {
    samples: {
      "body.float32": [0, 0.05, -1],
      "body.unsafe": [0, raw("9007199254740993")],
      "body.octal": [8, 9],
      "body.number": [1, "1", raw("1e400"), "", raw("1.50")],
      "body.ne": [2, 4],
      "body.required": [1, -1],
      "body.nilFails": [1],
      "body.flag": [false],
    },
    broken: {
      "body.float32": [0.2],
      "body.flag": [true],
      "body.number": [true, "x"],
      "body.nilFails": [null],
    },
    leftToServer: {
      "body.float32": ["max=0.1"], // Go rounds it first
      "body.unsafe": ["max=9007199254740993"], // more digits than a number in JavaScript
      "body.octal": ["min=010"], // 8 in Go
      "body.number": ["json.Number"],
      "body.ne": ["ne=3"],
      "body.required": ["required"],
      "body.nilFails": ["nil: max=5"],
      "body.flag": ["eq=false"],
    },
  },

  lists: {
    samples: {
      "body.keys": [{}, { a: "a" }, { abc: "a", "é😀": "b" }],
      "body.onlyKeys": [{}, { ab: "" }],
      "body.keysOnePtr": [{}, { a: null }, { abc: { name: "ab", size: 1 } }],
      "body.keysTwoPtrs": [{}, { a: null }, { abc: { name: "a", size: 10 } }],
      "body.nilFails": [[], ["ab"]],
      "body.omitArray": [[0, 0], [1, 1]],
      "body.omitzero": [[], ["a", "b"]],
      "body.unique": [[], ["a"], ["a", "b", "c"]],
      "body.uniqueDive": [[], ["ab"], ["ab", "abc"]],
    },
    broken: {
      "body.optional": [Array(1100).fill("a")], // more than the limit of 1000 issues
      "body.uniqueDive": [["ab", "ab"], ["a", "a"]],
      "body.unique": [["a", "a"]],
      "body.keys": [{ abcd: "a" }, { abcd: "" }],
      "body.onlyKeys": [{ a: "" }],
      "body.nilFails": [[null]],
      "body.keysOnePtr": [{ abcd: { name: "ab", size: null } }],
      "body.keysTwoPtrs": [{ abcd: { name: "ab", size: null } }, { a: { name: "a", size: null } }],
    },
    leftToServer: {
      "body.keys.*": ["max=3"],
      "body.onlyKeys.*": ["min=2"],
      "body.keysOnePtr.*": ["max=3"],
      "body.keysTwoPtrs.*": ["max=3"],
      "body.nilFails.*": ["nil: min=2"],
      "body.omitArray.*": ["min=1"], // whether an array is zero depends on its elements
      "body.omitzero": ["min=2"],
      "body.unique": ["unique"],
      "body.uniqueDive": ["unique"],
      "body.uniqueDive.*": ["min=2"], // Go does not look at the items if "unique" fails
    },
  },

  nested: {
    samples: {
      "body.maybeText": ["ab"],
      "body.taggedText": ["ab"],
      "body.omitzero": [{ x: 0 }, { x: 1 }, { x: 9, y: 0.25 }],
      "body.required": [{ text: "ab" }],
    },
    broken: {
      "body.omitzero": [{ x: 10, y: 0.5 }],
      "body.required": [{ text: "" }],
      "body.taggedText": [""],
    },
    leftToServer: {
      "body": ["required"], // of the embedded struct Tagged, which has no name of its own
      "body.maybeText": ["min=2"],
      "body.taggedText": ["min=2"],
      "body.omitzero.x": ["max=9"],
      "body.omitzero.y": ["lt=0.5"],
      "body.required": ["required"],
    },
  },

  omit: {
    samples: {
      "body.array": [[0, 0], [2, 3]],
      "body.timed": [{ at: "0001-01-01T00:00:00Z", text: "" }, { at: new Date(0), text: "ab" }],
      "body.deep": [{ timed: { at: "0001-01-01T00:00:00Z", text: "" }, text: "" }, { timed: { at: new Date(0), text: "ab" }, text: "ab" }],
      "body.rounded": [{ size: 0, text: "" }, { size: 1, text: "ab" }, { size: raw("1e-60"), text: "" }],
      "body.time": ["0001-01-01T00:00:00Z", "9999-01-01T00:00:00Z"],
      "body.bytes": ["", "YWJj"],
      "body.any": [null, "", 0, 5, "ab", [], { a: 1 }],
      "body.timedP.at": TIMES,
      "body.timeList.*.at": TIMES,
    },
    broken: {
      "body.timed": [{ at: new Date(0), text: "" }],
      "body.deep": [{ timed: { at: new Date(0), text: "" }, text: "" }, { timed: { at: "x", text: "" }, text: "" }],
      "body.rounded": [{ size: 1, text: "" }],
      "body.time": ["2000-01-01T00:00:00Z"],
      "body.bytes": ["YQ=="],
      "body.any": [raw("1e400")],
    },
    leftToServer: {
      "body.array.*": ["min=2"],
      "body.timed.at": ["content"],
      "body.timed.text": ["min=2"],
      "body.deep.timed.at": ["content"],
      "body.deep.timed.text": ["min=2"],
      "body.deep.text": ["min=2"],
      "body.rounded.text": ["min=2"],
      "body.time": ["content", "gt"],
      "body.bytes": ["content", "min=2"],
      "body.any": ["content"],
      "body.timedP.at": ["content"],
      "body.timeList.*.at": ["content"],
    },
  },

  opaque: {
    samples: {
      "body.time": TIMES,
      "body.timeP": TIMES.slice(2),
      "body.times.*": TIMES,
      "body.bytes": BYTES,
      "body.bytesList.*": BYTES.slice(1),
      "body.level": LEVELS,
      "body.levels.*": LEVELS,
      "body.addr": ["127.0.0.1", "::1", ""],
      "body.number": ["1234", "12", ""],
      "body.numbers.*": [1, "2", raw("1e999")],
      "body.any": [null, 1, "a", [], {}],
      "body.anyRule": [1, "a", [], {}],
      "body.anyList.*": [null, 1, "a", {}],
      "body.raw": [null, 1, "a", { a: [1] }],
      "body.inner.at": TIMES,
      "body.text": ["", "a", "a!", "😀😀😀😀😀😀😀😀", "abcdefgh"],
    },
    broken: {
      "body.timeP": ["9999-01-01T00:00:00Z"],
      "body.bytes": ["YWFhYWE="],
      "body.bytesList.*": [""],
      "body.any": [raw("1e400")],
      "body.anyRule": [null, raw("1e400")],
      "body.anyList.*": [raw("-1e400")],
      "body.number": ["12345", 12345],
      "body.text": ["!"],
    },
    leftToServer: {
      "": ["Validate"],
      "body.time": ["content"],
      "body.timeP": ["content", "lt"],
      "body.times.*": ["content"],
      "body.bytes": ["content", "max=4"],
      "body.bytesList.*": ["content", "min=1"],
      "body.level": ["content"],
      "body.levels.*": ["content"],
      "body.addr": ["content"],
      "body.number": ["json.Number", "max=4"],
      "body.numbers.*": ["json.Number"],
      "body.any": ["content"],
      "body.anyRule": ["content", "required"],
      "body.anyList.*": ["content"],
      "body.inner.at": ["content"],
    },
  },

  url: {
    samples: {
      extraText: ["ab"],
      extraInt: [3, "-1"],
      taggedText: ["ab"],
      small: [0, 0.05],
      at: TIMES,
      "times.*": TIMES,
    },
    broken: {
      taggedText: ["a", ""],
      extraText: ["a"],
      extraInt: [4],
      small: [0.2],
      email: ["@"],
    },
    leftToServer: {
      "": ["required"], // of the embedded struct Tagged
      email: ["email"],
      extraText: ["min=2"],
      extraInt: ["max=3"],
      taggedText: ["min=2"],
      small: ["max=0.1"],
      at: ["content"],
      "times.*": ["content"],
    },
  },

  form: {
    samples: { at: TIMES },
    broken: { email: ["a@b", "@"] },
    leftToServer: { at: ["content"], email: ["email"] },
  },
};
