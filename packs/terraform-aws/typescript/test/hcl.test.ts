// The writer against `terraform fmt`'s layout. The golden trees go through the real one in the
// `terraform` lane; these are the shapes they hold few of.
import { expect, test } from "bun:test";
import { attr, block, comment, expr, hclFile } from "../src/hcl.js";

test("lays a file out the way terraform fmt does", () => {
  const items = [
    block("data", ["aws_sns_topic", "alarms"], [attr("name", "on-call")], "targets.x.alarmTopic"),
    block("resource", ["a", "b"], [
      comment("Two lines\nof reason."),
      attr("n", 1),
      attr("longer", true),
      attr("tags", { Name: "x", "a b": expr("local.y") }),
      attr("after", []),
      block("empty", [], []),
      attr("last", { call: "jsonencode", value: { Id: "z" } }),
    ]),
  ];
  expect(hclFile("head", items)).toBe(`# head

data "aws_sns_topic" "alarms" { # targets.x.alarmTopic
  name = "on-call"
}

resource "a" "b" {
  # Two lines
  # of reason.
  n      = 1
  longer = true
  tags = {
    Name  = "x"
    "a b" = local.y
  }
  after = []

  empty {}

  last = jsonencode({
    Id = "z"
  })
}
`);
});

test("a string is a literal, whatever is in it", () => {
  expect(hclFile("h", [attr("a", 'say "${x}" %{if} \\ $5')])).toBe('# h\n\na = "say \\"$${x}\\" %%{if} \\\\ $5"\n');
});

test("a long list goes one value to a line", () => {
  const ids = Array.from({ length: 6 }, (_, i) => `subnet-0123456789abcde${i}`);
  expect(hclFile("h", [attr("ids", ids)])).toBe(`# h\n\nids = [\n${ids.map((id) => `  "${id}",\n`).join("")}]\n`);
});
