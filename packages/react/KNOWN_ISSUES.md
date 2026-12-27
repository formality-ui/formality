# Known Issues — @formality-ui/react

> React-adapter-specific limitations. For general Formality behavior, see the
> root [`README.md`](../../README.md) and PRD.

## `<UnusedFields/>` before a declared field, in server HTML

A server renders top to bottom, once. `<UnusedFields/>` placed _before_ a
`<Field name="a" />` cannot know that `a` follows, so the server HTML contains
`a` twice until the page's JavaScript runs. Place `<UnusedFields/>` after the
declared fields.

## React Hook Form before 7.68

Tested with 7.54.2 and 7.68. Other 7.x versions are allowed but not tested.
