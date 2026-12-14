import { describe, expect, it } from "vitest";
import { htmlToText } from "../server/html-text";

describe("htmlToText", () => {
  it("puts paragraphs, breaks, headings and list items on their own lines", () => {
    const html = "<h2>Goal</h2><p>Fix the <b>rounding</b>.<br/>Second line</p><ul><li>one</li><li>two</li></ul>";
    expect(htmlToText(html)).toBe("Goal\nFix the rounding.\nSecond line\n- one\n- two");
  });

  it("keeps the bullet on the line of a list item whose text is in a paragraph", () => {
    expect(htmlToText("<ul><li><p>First item</p></li><li> <p class=\"x\">Second</p></li></ul>")).toBe("- First item\n- Second");
  });

  it("drops script and style with their content", () => {
    expect(htmlToText("<p>a</p><script>alert(1)</script><style>p{color:red}</style><p>b</p>")).toBe("a\nb");
  });

  it("decodes entities and keeps text that only looks like a tag", () => {
    expect(htmlToText("<p>a &amp; b &lt;c&gt; &quot;d&quot; &#39;e&#39; &#x41; &nbsp;f</p>")).toBe(`a & b <c> "d" 'e' A  f`);
    expect(htmlToText("<p>&bogus; &#99999999;</p>")).toBe("&bogus; &#99999999;");
  });

  it("collapses blank lines and trims", () => {
    expect(htmlToText("\n\n<p>a</p><p></p><p></p><p>b</p>\n\n")).toBe("a\nb");
  });

  it("returns an empty string for nothing", () => {
    expect(htmlToText("")).toBe("");
  });
});
