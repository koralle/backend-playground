import type { Child } from 'hono/jsx'
import { config } from '../config.ts'

export function Layout(props: { title: string; moduleId: string; children: Child }) {
  return (
    <html lang="ja">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{props.title} | Backend Playground</title>
        <link rel="stylesheet" href="/style.css" />
      </head>
      <body data-module={props.moduleId}>
        <header class="site-header">
          <a class="brand" href="/">
            Backend Playground
          </a>
          <span class="muted">localhost:{config.port}</span>
        </header>
        <main>{props.children}</main>
        <script src="/app.js" defer></script>
      </body>
    </html>
  )
}

export function Concept(props: { children: Child }) {
  return <p class="concept">{props.children}</p>
}

export function Panel(props: { id: string; title: string; children?: Child }) {
  return (
    <section class="panel">
      <h2>{props.title}</h2>
      <div id={props.id}>{props.children}</div>
    </section>
  )
}

export function Try(props: { items: string[] }) {
  return (
    <section class="try">
      <h2>試してみよう</h2>
      <ul>
        {props.items.map((item) => (
          <li>{item}</li>
        ))}
      </ul>
    </section>
  )
}

export function Field(props: { label: string; children: Child }) {
  return (
    <label class="field">
      <span>{props.label}</span>
      {props.children}
    </label>
  )
}

export function ErrorNote() {
  return <p id="error" class="error" hidden />
}
