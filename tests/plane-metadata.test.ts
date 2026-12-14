import { describe, expect, it } from "vitest";
import { readPlaneMetadata } from "../shared/plane-metadata";

const plane = (url: string) => ({
  plane: {
    host: "http://localhost:8000",
    workspace_slug: "vtc",
    project_id: "p-1",
    work_item_id: "wi-42",
    key: "NT-42",
    title: "Fix rounding",
    url,
  },
});

describe("readPlaneMetadata", () => {
  it("accepts a link to a web page", () => {
    expect(readPlaneMetadata(plane("https://plane.example/vtc/browse/NT-42/"))?.key).toBe("NT-42");
    expect(readPlaneMetadata(plane("http://localhost:3000/vtc/browse/NT-42/"))?.key).toBe("NT-42");
  });

  it("refuses a link the pill must not open outside the app", () => {
    for (const url of ["javascript:alert(1)", "file:///etc/passwd", "custom-app://run", "not a url", ""]) {
      expect(readPlaneMetadata(plane(url))).toBeNull();
    }
  });
});
