# Copy for ActivePress (#508)

Documents → **Export… → Copy for ActivePress** copies a Markdown document as one block that an
ActivePress lesson or site page shows as an interactive document. It works in Edit and Preview and
copies the text shown in that window, unsaved edits included. Nothing is uploaded or stored: the
text leaves TypeBridge only through the clipboard.

1. Choose **Copy for ActivePress**, read the confirmation and press **Copy block**. If the browser
   refuses clipboard access, the block is shown selected for manual copying.
2. In ActivePress, paste it on a blank line at the top level of the lesson or page, outside lists,
   other code blocks and components.
3. Check the ActivePress preview. Saving and publishing there are separate steps, and later edits
   in TypeBridge need another copy.

For example, this document

````markdown
# Trip cost

```calc
input days = 3 in 1..14
total = days * 120
```

:slider[Days]{input=days step=1}

Total: :value[total]
````

is copied as

`````markdown
````active-md
# Trip cost

```calc
input days = 3 in 1..14
total = days * 120
```

:slider[Days]{input=days step=1}

Total: :value[total]
````
`````

## What is copied

- The whole Markdown source, comments and formulas included. The document title, current input
  values, quiz attempts and anything else TypeBridge keeps beside the text stay here. Values
  written in the text are part of it: readers start with the author's values.
- The text is not changed, except that line endings become LF. The outer fence has at least four
  backticks and always one more than the longest run inside, so the document cannot close it.
- Keep the document in one block: each block has its own values.

## Limits

- **128 KiB** (131,072 bytes) of Markdown per document. A larger one is refused with its size.
  ActivePress applies the same limit to an asset file.
- **Quizzes** can be copied, after a warning. ActivePress renders documents without quiz support,
  so questions appear as their source text, with the correct answers visible, and cannot be checked.
  For text with a question marker, the status line says **Checking the document…** until the
  confirmation opens; the block is still the text at the click. The status then says **Check finished.**,
  including when the checker was unavailable; the quiz warning remains conservative.
- A NUL character or half of a surrogate pair cannot be copied unchanged; the message names the line.
- ActivePress language notes (`:ru[…]`, `:::ru`) and its other components belong outside the block.
  Inside it they stay plain text.
- Relative links, the size limit of the rendered page and features of a newer ActiveMD version
  can differ from TypeBridge's Preview; the ActivePress preview is the check that counts.

**The same document in several places.** Export it as **Markdown**, save the file in the item's own
assets with a simple name and insert `<ActiveDocument source="../assets/model.md" />`.

## What was tested

The fence format was run through course-platform's own MDX step (`remarkActiveBlocks` at `00896d9`,
`@mdx-js/mdx` 3.1.1): each sample gave exactly one interactive document with unchanged source
([#508](https://github.com/vchernoy/typebridge/issues/508#issuecomment-7829594741)). TypeBridge's
tests parse the same cases with ActiveMD 0.42.1. A pasted block in a running ActivePress has not
been tried yet. Embedding a TypeBridge page in an iframe is a different feature
([#385](https://github.com/vchernoy/typebridge/issues/385)).
