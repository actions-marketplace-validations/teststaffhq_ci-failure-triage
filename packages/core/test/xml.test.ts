import { describe, expect, it } from "vitest";

import { analyze } from "../src/index";
import { decodeEntities, parseXml, XmlError } from "../src/xml";

describe("XML tokenizer", () => {
  it("elements, attributes in both quote styles, self-closing tags", () => {
    const root = parseXml(`<a x="1" y='two "q"' z = "3"><b/><c k='v'>t</c></a>`);
    expect(root.name).toBe("a");
    expect([...root.attrs]).toEqual([
      ["x", "1"],
      ["y", 'two "q"'],
      ["z", "3"],
    ]);
    expect(root.children.map((c) => c.name)).toEqual(["b", "c"]);
    expect(root.children[1]!.text).toBe("t");
  });

  it("CDATA is taken as is; comments and processing instructions are skipped", () => {
    const root = parseXml(`<?xml version="1.0"?><!-- c --><a><![CDATA[x < y && <b>]]><!-- <b/> -->tail</a>`);
    expect(root.text).toBe("x < y && <b>tail");
    expect(root.children).toEqual([]);
  });

  it("the five predefined entities and numeric references, in text and attributes", () => {
    expect(decodeEntities("&lt;&gt;&amp;&quot;&apos; &#65;&#x42; &#0; &#xD800; &unknown;")).toBe(`<>&"' AB � � &unknown;`);
    expect(parseXml(`<a m="&lt;3&gt; &amp;&#10;x">&amp;lt;</a>`).attrs.get("m")).toBe("<3> &\nx");
  });

  it("an entity-expansion attempt expands nothing", () => {
    const lol = `<?xml version="1.0"?>
<!DOCTYPE lolz [
  <!ENTITY lol "lol">
  <!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">
  <!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">
  <!ENTITY ext SYSTEM "file:///etc/passwd">
]>
<testsuite name="&lol3;"><testcase name="x"><failure message="&ext;">&lol3;</failure></testcase></testsuite>`;
    const root = parseXml(lol);
    expect(root.attrs.get("name")).toBe("&lol3;");
    expect(root.children[0]!.children[0]!.text).toBe("&lol3;");
  });

  it("nested suites are read at every depth", async () => {
    const r = await analyze([
      {
        name: "nested.xml",
        data: `<testsuites><testsuite name="outer"><testsuite name="inner"><testcase classname="A" name="x"/>
          <testsuite name="deeper"><testcase classname="A" name="y"><error type="java.lang.IllegalStateException" message="bad state of the cart here"/></testcase></testsuite>
        </testsuite></testsuite></testsuites>`,
      },
    ]);
    expect(r.tests.map((t) => [t.suite, t.name, t.status])).toEqual([
      ["inner", "A › x", "passed"],
      ["deeper", "A › y", "failed"],
    ]);
    expect(r.tests[1]!.attempts[0]!.errorType).toBe("java.lang.IllegalStateException");
  });

  it("mocha-junit-reporter: the spec path on the testsuite is the file", async () => {
    const r = await analyze([
      { name: "m.xml", data: `<testsuites><testsuite name="Root Suite" file="cypress/e2e/cart.cy.ts"><testcase classname="Cart" name="adds"/></testsuite></testsuites>` },
    ]);
    expect(r.tests[0]!.file).toBe("cypress/e2e/cart.cy.ts");
  });

  it("malformed input throws an XmlError, never a message that quotes the input", () => {
    for (const bad of ["<a><b></a>", "<a", '<a x="1>', "<a><!-- x</a>", "<a><![CDATA[x</a>", "", "text only"]) {
      let err: unknown;
      try {
        parseXml(bad);
      } catch (e) {
        err = e;
      }
      expect(err, bad).toBeInstanceOf(XmlError);
    }
  });

  it("keeps no text of system-out when asked", () => {
    const root = parseXml("<a><system-out>secret</system-out><b>kept</b></a>", { skipText: new Set(["system-out"]) });
    expect(root.children[0]!.text).toBe("");
    expect(root.children[1]!.text).toBe("kept");
  });
});
