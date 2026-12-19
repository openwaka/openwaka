import { test } from "node:test";
import assert from "node:assert/strict";
import { crc32 } from "node:zlib";
import { writeZip } from "../../../../packages/db/src/zip";
import { archive, csv, office, pngSize } from "./artifacts";

test("CSV retains quoted delimiters and row identity", () => {
  const rows = csv(Buffer.from('item,value\r\n"not,A",900\r\nA,"two ""words""\nnext"\r\n'));
  assert.deepEqual(rows.find(r => r[0] === "A"), ["A", 'two "words"\nnext']);
  for (const input of ['a,"x', 'a,b\n2', 'a,"x"x']) assert.throws(() => csv(Buffer.from(input)));
  assert.throws(() => csv(Buffer.from([255])));
});

test("PNG dimensions require valid chunks, compressed data and trailer", () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  assert.deepEqual(pngSize(png), { width: 1, height: 1 });
  assert.throws(() => pngSize(png.subarray(0, -1)));
  png[18] ^= 1;
  assert.throws(() => pngSize(png));
  png.writeUInt32BE(crc32(png.subarray(12, 29)), 29);
  assert.throws(() => pngSize(png), /dimensions/);
});

const zip = (files: Record<string, string>) => writeZip(Object.entries(files).map(([path, s]) => ({ path, bytes: Buffer.from(s) })));
test("reject corrupt or truncated archives", () => {
  const data = zip({ "run.sh": "echo ready" });
  assert.equal(archive(data).get("run.sh")?.bytes.toString(), "echo ready");
  assert.throws(() => archive(data.subarray(0, -5)));
  data[14] ^= 1;
  assert.throws(() => archive(data));
});

test("follow only referenced worksheets and slide paragraphs", () => {
  const files = {
    "xl/workbook.xml": '<workbook><sheet name="Sales" r:id="s2"/></workbook>',
    "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="s2" Target="/xl/worksheets/b.xml"/></Relationships>',
    "xl/worksheets/a.xml": "<worksheet>decoy</worksheet>",
    "xl/worksheets/b.xml": '<worksheet><row><c r="A1" t="s"><v>1</v></c><c r="B1"><v>48</v></c></row></worksheet>',
    "xl/sharedStrings.xml": "<sst><si><t>decoy</t></si><si><t>Sales</t></si></sst>",
    "ppt/presentation.xml": '<p:presentation><p:sldId r:id="r2"/></p:presentation>',
    "ppt/_rels/presentation.xml.rels": '<Relationships><Relationship Target="slides/b.xml" Id="r2"/></Relationships>',
    "ppt/slides/b.xml": "<p:sld><a:p><a:t>Net &amp; gross</a:t></a:p></p:sld>",
    "ppt/notesSlides/a.xml": "<a:p><a:t>decoy</a:t></a:p>",
  };
  assert.deepEqual(office(zip(files), "xlsx")[0].rows, [[{ ref: "A1", value: "Sales" }, { ref: "B1", value: "48" }]]);
  assert.deepEqual(office(zip(files), "pptx")[0].paragraphs, ["Net & gross"]);
  const sparse = '<worksheet><row/><row><c r="A2"/><c r="B2"><v>21</v></c></row></worksheet>';
  assert.deepEqual(office(zip({ ...files, "xl/worksheets/b.xml": sparse }), "xlsx")[0].rows,
    [[], [{ ref: "A2", value: "" }, { ref: "B2", value: "21" }]]);
  assert.throws(() => office(zip({ ...files, "xl/worksheets/b.xml": "<worksheet>" }), "xlsx"));
  assert.throws(() => office(zip({ ...files, "ppt/presentation.xml": '<presentation><sldId r:id="none"/></presentation>' }), "pptx"));
});
