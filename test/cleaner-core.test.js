// Tests for cleaner-core.js
import { cleanHtml, DEFAULTS } from "../cleaner-core.js";

describe("cleanHtml core functionality", () => {
  test("removes script tags by default", () => {
    const input = "<div>Before<script>alert('x');</script>After</div>";
    const { html } = cleanHtml(input);
    expect(html).not.toMatch(/<script>/i);
    expect(html).toContain("BeforeAfter");
  });

  test("keeps script when option disabled", () => {
    const input = "<script>console.log('keep');</script>";
    const { html } = cleanHtml(input, { removeScripts: false });
    expect(html).toMatch(/<script>/i);
  });

  test("removes class attributes by default", () => {
    const input = "<div class=\"foo bar\">Content</div>";
    const { html } = cleanHtml(input);
    expect(html).not.toMatch(/class=/i);
  });

  test("preserves aria-label while dropping other aria-*", () => {
    const input = "<button aria-label='Close' aria-hidden='true'>X</button>";
    const { html } = cleanHtml(input);
    expect(html).toMatch(/aria-label="Close"/i);
    expect(html).not.toMatch(/aria-hidden/i);
  });

  test("collapses whitespace when enabled", () => {
    const input = "<div>   A   \n   B   </div>";
    const { html } = cleanHtml(input, { collapseWhitespace: true });
    // Should not contain multiple spaces or line breaks between tags
    expect(html).toMatch(/>A B<\/div>/);
  });
});
