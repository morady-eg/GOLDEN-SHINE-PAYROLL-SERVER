# Arabic in report PDFs

**Decision.** pdfkit for shaping, and the reordering done by us, once, in `src/pdf-text.ts`. The
order comes from the Unicode bidi levels (bidi-js); the words of a line are drawn one at a time at
computed positions, right to left, with a measured space between them.

**Why.** pdfkit shapes a right-to-left word correctly but reorders the words of a line itself, and
it drops the space at some of the boundaries it creates: the same line came out as
`الحضورتقرير` while the string tests passed. The PDF's own word positions proved the library was
merging two words into one token. Drawing one word at a time leaves nothing for the library to
reorder.

**Rejected.** Handing pdfkit a whole line (drops spaces), pre-reversing the string (double
reversal), a second library (pdfkit shapes Arabic correctly; the defect was layout, not shaping),
and drawing each character (destroys the joins).

**Proven by.** `tests/pdf-text.test.mjs` asserts the exact expected string for each of the five
report lines, that the output has exactly the characters of the input, and the drawn positions on
a stub document: every gap is one space wide and the first word drawn is the rightmost. The page
itself was rendered to an image and looked at, not assumed.
