# Release review

**Build 42** · [View checks](https://example.org)

## Delivery report

| Step | Owner | Pass |
| :--- | :---: | ---: |
| Parse | Core | 128 |
| Render | UI | 96 |
| Save | API | 32 |

```js
const build = "ready";
let passed = 256; // all checks
```

## Formula and workflow

Distance $d = \sqrt{x^2 + y^2}$

```mermaid
graph LR
A[Draft]; B[Review]; C[Ship]
A --> B; B --> C
```
