# Draft: Keep "Import PDF", or remove it?

**Status: draft (not ready).** Needs an answer from Brendan. Found while writing
the a11 batch.

## The question

The Programs page offers "Import PDF", but the production image does not install
`pdftotext` (`packages/api/Dockerfile` adds only `unzip`), so it cannot work on
the deployed app. Do you still want to import Muscle and Strength PDFs there?

## Options

1. Add `poppler-utils` to the runtime stage (daytime change; the night agent may
   not edit the Dockerfile). Then test one real upload.
2. Remove the button and the route; Import JSON stays.

## Recommendation

Option 2 if you have not used it lately: less code and no extra package in the
image. Nothing is decided until you answer. Spec a11 is safe with either.
