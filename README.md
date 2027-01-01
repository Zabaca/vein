# Vein

A small web framework for [Blood](https://github.com/anomalyco/blood). You write the page, its behaviour and its server functions in Blood. The server draws the first page, then the same code runs in the browser as WebAssembly.

**This is an experiment.** Blood is pre-alpha, and Vein has only ever run its own two examples. Don't put it in front of users.

<img src="docs/todo.png" alt="The todo example: a list with drag handles, tick boxes and an add box" width="400">

## An app

This is all of [`examples/counter`](examples/counter/counter.blood):

```blood
namespace counter

@derive(std.Json, vein.Msg)
pub enum Msg { Up, Down, Step }

@derive(vein.Model)
pub struct Model {
    count: i64 = 0
    step: i64 = 1
}

impl vein.Program<Msg, vein.NoReply> for Model {
    fn start() -> Self { Model {} }
    fn title(m: Self) -> str { "Counter" }
    fn draw(m: Self, mut page: vein.Page) -> html.Html {
        vein"""
        <h1>${"${m.count}"}</h1>
        <button @click=${Msg.Down}>Less</button> <button @click=${Msg.Up}>More</button>
        <label>By <input value="${"${m.step}"}" @input=${Msg.Step}></label>
        """
    }
    fn on(mut m: Self, move msg: Msg, mut ev: vein.Event) {
        match msg {
            .Up => m.count += m.step
            .Down => m.count -= m.step
            .Step => m.step = std.num.parse_i64(ev.value) ?? m.step
        }
    }
    fn reply(mut m: Self, move r: vein.NoReply) {}
    fn failed(mut m: Self, msg: Msg, value: str) {}
}

@export("vein")
pub fn run(op: u32, app: u64, a: [u8], b: [u8], mut out: [u8]) -> u64 { vein.run<Model, Msg, vein.NoReply>(op, app, a, b, mut out) }

pub fn root() {}
```

`draw` turns the state into HTML. `@click`, `@input` and the other events name a message, and `on` changes the state when one arrives. `@keydown.enter` takes over that key and leaves Shift and Enter alone, for a box that sends on Enter. [`web/bridge.js`](web/bridge.js) patches the page to match, keeping focus, the caret and the elements that stayed.

In a template, white space that holds a line break between elements is layout and isn't part of the page, on the server as in the browser. Inside a `<pre>` and a `<textarea>` it is kept. For a space between two elements on separate lines, put them on one line.

What a `vein"…"` template's hole holds is never layout: a text that is only spaces or line breaks is on the page as it is, so `white-space: pre-wrap` shows a typed line break, also one alone between two links. The template's own white space on either side of it stays with it, as with any other text. A plain `html"…"` template knows nothing of this and loses such a text.

### Values in attributes

A value is written where it stands, escaped, as in `class="${kind}"` or `value="${m.name}"`. Where [Blood's `html` package](https://github.com/anomalyco/blood) takes none, because text there could run a script or load something, the value is left out, and the server's output and the browser's console say so once, with the attribute and the element.

A `style`, and a `<style>`, takes a number: `style="width: ${m.done}%"`, `left: ${x}px`, `--done: ${n}`. A text that is only a number counts, such as `${"${m.done}"}`. Any other text is left out, whatever it says. A colour or a length that isn't a plain number goes in as [`html.Css.Value`](https://github.com/anomalyco/blood), which checks it:

```blood
let colour = html.Css.Value.hex(label.colour) catch { _ => html.Css.Value.rgb(128u8, 128u8, 128u8) }
vein"""
<span style="background: ${colour}">${label.name}</span>
"""
```

Also left out, and said: a value in `srcset` or in an `on..` attribute such as `onclick`, and a text in the code of a `<style>` or `<script>`. An address that `html` refuses, such as a `javascript:` one, is written as `about:invalid`.

### Drop-down lists and drawings

A `<select>`, an `<svg>` and a `<math>` take HTML from a hole as a `<ul>` does, also from `page.each`: `<select>${options}</select>`, `<svg>${shapes}</svg>`.

- **What was chosen in a `<select>` stays chosen** when its choices change, told by its `value`, as long as it is still there. When the app marks another choice `selected` than it did before (`${html.flag("selected", ..)}`), that one is chosen. Where the chosen one has gone, the list is as on a first visit. Nothing is sent to the app then: it hears of what a visitor chooses, by `@change`, and not of this.
- **Some HTML stays out** of these three, and the server's output and the browser's console say so: what has a `<script>`, `<style>`, `<iframe>`, `<noscript>`, `<animate>` or `<set>` in it (or `<noembed>`, `<noframes>`, `<xmp>`, `<plaintext>`), a `<![CDATA[`, or a `<title>` or `<textarea>` that holds more than text. [Blood's `html` package](https://github.com/anomalyco/blood) takes no HTML there at all, as HTML written for the rest of the page can be read another way in them: a text could become markup, or a link get an address that runs a script. Vein lets in only what reads the same. Write such a part into the template of the drawing itself, where `html` checks it.
- A `<title>` on a shape, its tooltip, takes a text.

A `<script>`, `<style>`, `<textarea>`, `<title>` and `<template>` take no HTML from a hole: `vein` stops the build and says what to write instead. It does so where the sources say for certain that a hole is HTML.

### Forms without scripts

A form with `@submit` and no `method` or `action` of its own gets `method="post"`, so that where no script takes it over, nothing typed into it gets into an address. The server answers such a post with the page and changes nothing. A route of the app that takes `POST` at that address gets it instead.

## What a visitor expects

These work by themselves, in every app:

- **The first moment.** A click, Enter or a sent form that comes before the page's script has arrived is held, and done when it has. A form with an `action` of its own goes to the server as it always did. This takes a few lines of script in the page, which `vein.server.app` writes: an app whose `Content-Security-Policy` refuses inline script does without it.
- **While the next page loads**, the one being left takes no clicks, which would be lost with it. Links still work, and what is typed goes to the next page: see [Typing while a page loads](#typing-while-a-page-loads).
- **A server that is away.** A link followed then leaves the page as it is, and goes there once the server is back.
- **A button that goes away** when clicked is never turned into its neighbour by that click.

These take one line, or one attribute:

| What | Write |
|---|---|
| Send the visitor to another page after a message, from a page or a component | `ev.visit("/done")` in `on`. With a message that saves, they go once it is saved, and stay if that fails. A server function sends them with `visit.redirect("/done")` |
| Keep the place in a scrolled list when rows come above | `<ul data-v-scroll>`, with a `vein.key` on each row. The row at its top stays there, also when the list is scrolled to its very top. A button for older rows may sit above the rows, in an element with a key or without one, or inside the first row, and other lines may stand around the rows, above or below them, hidden or shown, with a key or without one. The place is held by a row that was in sight, not by what stands around the rows, and where only the button and its lines were in sight, by the first row below them. Rows from `page.each` are known as rows. Others are known by the new ones that come right above them in the first half of the list, so there have no more lines above the rows than rows, and use `page.each` where rows also come or go in the middle |
| Keep a list at its bottom while it is there, as a chat | `<ul data-v-scroll="bottom">`, with a `vein.key` on each row. It also starts there. On a link to a page that draws the same list with a row that was in sight, as when a thread opens beside it, it keeps its place; a new list, or one with other rows, starts at its bottom, and back and forward go to where they were. A list inside a component is new on every page |
| Say where the focus goes when what has it goes away | `data-v-focus` on the field to take it, or on an element around it. The nearest one counts |
| Show in the title of a background tab that something is new | `data-v-away` on an element of the page, and a `title` that says so, such as `Inbox (3)` |
| Show a time in the visitor's own time zone and language | `${vein.time(seconds)}`, in seconds since 1970. It is text of the page, in UTC until the script runs |

A tab out of sight with `data-v-away` sends one request a minute (a browser may make it less often). The server loads the page to get its title, and answers with about 100 bytes and the title, plus headers, whether or not anything changed. The rest of the page is fetched when the tab is back in sight. While loading for such a tab, `visit.away` is set: mark nothing as read then.

## Long lists

Give each row a type that holds everything it shows, and hand the rows to `page.each`:

```blood
@derive(Eq, Hash)
struct Line { item: Item, edit: Option<Edit> }

impl vein.Row for Line {
    fn draw(l: Line) -> html.Html {
        vein"""
        <li ${vein.key("${l.item.id}")}>${l.item.title}</li>
        """
    }
}
```

```blood
<ul>${page.each("items", move rows)}</ul>
```

A row equal to one drawn last time isn't drawn, parsed or compared with the page again. A row can only draw from its own fields, so it can't go stale.

A row that did change isn't parsed as HTML either, as long as it is an ordinary template. In the browser a template also keeps its fixed text and its values apart, and `each` sends the fixed text of a shape of row once, and after that only values. A new row is then a copy of that shape, and on a row that is there only what differs is set, as text or as an attribute's value. While it draws a row there, the template escapes text and plain attributes (`class`, `id`, `title`, `value`, `data-…`, `aria-…` and the like) itself, to the byte as `html` does, and asks `html` about every other attribute, every address among them. A shape is sent only after a row of it has come out the same as `html` draws it. Nothing has to be written for this, and nested templates are fine.

Some rows go the old way, as HTML that is parsed and compared with what is on the page. It looks the same, only slower:

- **For that time only:** the first row of a shape not met before, a row where a condition just added or removed an element or an attribute (such as `html.flag`), and a row with a value that holds a NUL or a carriage return, or an address that `html` refuses, such as a `javascript:` one.
- **Always:** a row that isn't one element with a `vein.key`, or has inside it
  - a keyed list;
  - a `textarea`, `select`, `pre`, `details`, `dialog`, `iframe`, `script`, `style`, `template`, `noscript`, `contenteditable` or custom element;
  - a comment, as raw HTML may bring, a `title` element, or a tag written in capitals;
  - a value in an attribute without quotes (`data-n=${n}`);
  - an `<animate>` or a `<set>`;
  - a value in a `svg` or `math` element's attribute that isn't a plain one, or an `html.Attr` or HTML from a hole inside one;
  - text written straight into a table or a table row, outside its cells.
- **Always:** a row whose HTML isn't all from `vein` templates in a way that repeats, such as `html"..."` or `html.Html.concat` with something of the row's own in it.
- **Always:** the rows of a list inside a `pre`, where all white space is kept as drawn.
- **Always, with the rest of the page:** the rows of a list straight inside an `svg`, `math` or `table` element. In a `tbody` they go the new way.

The todo example with 1,000 rows, against the same app in React 19, in milliseconds (`bun run test` measures it):

| | Vein | React |
|---|---|---|
| Type a letter in the add box | 0.8 | 1.3 |
| Change every tenth row | 15 | 11 |
| Reverse the list | 232 | 224 |
| Replace every row | 315 | 273 |

Measured on a slow machine, so compare the columns and not the size of the numbers: a virtual x86-64 Linux machine with 2 CPUs and 4 GB, headless Chromium 156. The two apps take turns, and each figure is the middle one of five runs.

Changing every tenth row and replacing every row are still slower than in React. Most of that is the bridge making and filling the elements; the rest is the app drawing the rows as HTML in WebAssembly.

## Components

A component is a piece of a page with state and messages of its own, such as a menu that knows whether it is open:

```blood
@derive(std.Json, vein.Msg)
pub enum Msg { Toggle, Pick(u64) }

/// What the page gives it. Each choice comes with the page's own message for it.
@derive(std.Json)
pub struct Props<O> { pub label: str, pub choices: Vec<O> }

pub struct Menu { pub open: bool = false }

impl<O: std.Json> vein.Component<Props<O>, Msg, O> for Menu {
    fn start(p: Props<O>) -> Menu { Menu {} }

    fn draw(c: Menu, p: Props<O>) -> html.Html {
        let choices: Vec<html.Html> = []
        for i in 0..(if c.open { p.choices.len() } else { 0 }) {
            choices.push(vein"""
                <button @click=${Msg.Pick(i)}>${"${i}"}</button>
                """)
        }
        vein"""
        <span><button @click=${Msg.Toggle}>${p.label}</button>$choices</span>
        """
    }

    fn on(mut c: Menu, p: Props<O>, move msg: Msg, mut ev: vein.Event, mut page: vein.Tell<O>) {
        match msg {
            .Toggle => c.open = !c.open
            .Pick(i) => {
                c.open = false
                if i < p.choices.len() { page.tell(p.choices[i]) }
            }
        }
    }
}
```

Putting one on a page is one line, in `draw` or in a row of `page.each`. The name tells it from the others:

```blood
${vein.put("sort", Menu {}, Props<app.Msg> { label: "Sort", choices: [app.Msg.ByName, app.Msg.ByDate] })}
```

Each kind of component also has one line where the app starts, with `vein.run_with` in place of `vein.run`:

```blood
vein.run_with<Model, Msg, vein.NoReply>(op, app, a, b, mut out) { (mut part: vein.Part<Msg>) -> () => vein.has(mut part, Menu {}) }
```

Without it, the component's place on the page says that the line is missing.

- A component keeps its state for as long as its name is on the page, through redraws, reorders and new data from the server. On another page it starts afresh.
- When only its state changes, only it is drawn and patched. The server draws it as `start` makes it.
- Its props are sent through JSON. New ones reach a component that is already there.
- What it tells the page are the page's own messages, and the compiler checks that on the `vein.has` line.
- Each kind needs an enum of messages of its own.
- A component in another package works the same: [`test/menubox`](test/menubox/menubox.blood) is one.

### Content from the page

A dialog or a set of tabs wraps something of the page's. `vein.put_with` hands it over, and the component says where it goes with `vein.slot()`:

```blood
${vein.put_with("rename", Dialog {}, DialogProps { label: "Rename", done: m.renames }, vein"""
    <form @submit=${Msg.Rename}><input autofocus value="${m.name}" @input=${Msg.Named}> <button>Save</button></form>
    """)}
```

```blood
// In the dialog's `draw`, while it is open.
vein"""
<div role="dialog" aria-modal="true" aria-label="${p.label}" @dismiss=${DialogMsg.Close}>
  ${vein.slot()}
  <button @click=${DialogMsg.Close}>Close</button>
</div>
"""
```

- The page draws the content, with its own messages: a click in it reaches the page, not the component. It may hold other components.
- While the component draws no slot, the content is not on the page, and components in it start afresh when it is back.
- A component has one slot, and can't pass what it was given on to a component inside it.
- The page can't send a component a message. To have a dialog shut after a save, give it a number that the page counts up, as `done` here, and keep the number it had when it opened.

[`test/probe/page/widgets.blood`](test/probe/page/widgets.blood) has this dialog, and the field below.

### Calling the server

A component calls [server functions](#server-functions) as a page does, and gets the answers itself. It names the service's `Reply` as a fourth type and takes it in `reply`. Here is a field with suggestions:

```blood
impl vein.Component<str, SearchMsg, app.Msg, Api.Reply> for Search {
    // `start`, and a `draw` with the field and what was found.

    fn on(mut c: Search, label: str, move msg: SearchMsg, mut ev: vein.Event, mut page: vein.Tell<app.Msg>) {
        match msg {
            .Typed => {
                c.typed = ev.value.clone()
                Api.Ask.search(mut ev, c.typed.clone())
            }
            // ..
        }
    }

    fn reply(mut c: Search, label: str, move r: Api.Reply, mut page: vein.Tell<app.Msg>) {
        match r {
            // Answers can come in any order.
            .Search { q, value } => if q == c.typed { c.found = move value }
            .SearchFailed { q } => if q == c.typed { c.broke = true }
            _ => ()
        }
    }
}
```

- A call goes at once. It waits for no other call, only for the saves the page made before it.
- A call with no answer after 30 seconds has failed, as one whose connection was cut: see [Server functions](#server-functions).
- An answer for a component that has gone is dropped.
- If what the call changed shows on the page, the page fetches it.

### Focus, Escape and clicks outside

None of this needs a script of the app's own, and it works in the page's own templates too.

- `@dismiss=${...}` sends its message on Escape and on a click outside the element. Put it on an element that is only there while it is open. With several open, Escape takes the one with the focus, or else the newest.
- An element with `autofocus` takes the focus when it appears. When what was open goes, and the focus with it, the focus returns to what opened it.
- An element with `aria-modal="true"` keeps the focus inside while it is there: Tab goes round.

## Server functions

Declare what only the server can do, as in [`examples/todo/api.blood`](examples/todo/api.blood):

```blood
@derive(vein.Remote)
pub service Api {
    /// Renames a todo, unless another has that title. Answers the title as saved.
    fn rename(id: u64, title: str) -> str fails { TitleTaken, Gone, vein.Failed }
}
```

The browser calls `Api.Ask.rename(mut ev, id, title)`. The answer arrives in `reply` as an `Api.Reply`, with one case for the result and one for each error. Change an argument or add an error, and every place that doesn't handle it stops compiling. There is no separate generation step.

A server function can take a `vein.Visit` to read the request's cookies, headers and query, set a cookie or redirect. Logins, sessions and retries are left to the app: a call that fails is tried once, and the app is told. A call that has had no answer for 30 seconds fails the same way as one whose connection was cut: it may have run, so it isn't sent again by itself, and the page's next call goes. A [save](#saving) is waited for just as long.

What a visitor presses before the script has arrived is done once it has, a moment after `mount`. What your `start.js` does right after `mount`, in the same turn, comes first: a value the script gives the app there with `send`, such as a random key against sending twice, is in place for those presses.

## Files

A file is one more argument:

```blood
fn add_photo(id: u64, photo: vein.File) -> str fails { NotAPicture, Gone, vein.Failed }
```

An `<input type="file" @change=${Msg.Picture}>` hands what was picked to `on` in `ev.files`, and `Api.Ask.add_photo(mut ev, id, file)` sends it. While it is on its way, `page.sending` holds how far it is.

The browser sends a file in pieces of up to 1 MB, and the server writes each to disk as it arrives. The app says how much it takes and where files wait:

```blood
provide { vein.server.Uploads.In("waiting", vein.server.Limits { file: 10_000_000 }) } { ... }
```

In the server function, `Uploads.path(photo)` is the file to look into, and `Uploads.keep(photo, to)` moves it to where the app wants it. One that isn't kept is deleted when the function ends, and one that never arrives whole makes way for others after ten minutes (a whole one whose call never comes, after an hour). `Limits` also bounds how much may wait at a time, for all visitors together. `accept` in the `Backend` can turn a file away before any of it is sent, by who asks or what it claims to be. Its name and kind are only what the browser says, so the todo example reads the first bytes to tell whether it is a picture.

A file that stops halfway starts again from the beginning, and only when the app asks.

## Saving

Mark a message `@vein.Msg(save: true)` and the page changes at once while the server saves it behind. The two sides each have their own code for it: `on` changes the page, and the app's server changes the database, with one `UPDATE` for a tick ([`examples/todoserver/server.blood`](examples/todoserver/server.blood)).

The server answers with a short mark of the state it ended up with. If the browser's own state has the same mark, nothing more is sent. If not, because another device changed something or the two disagree, the browser fetches the page's data and shows that. A save that fails is undone on the page, and `failed` in the app is told which. That is the place to keep what was typed, in a field the server doesn't fill.

A save that has had no answer for 30 seconds, long enough for a slow connection, fails the same way as one whose connection was cut: it may have run, so it isn't sent again by itself, and what waits behind it goes on.

Ticking a todo in a list of 1,000 takes the server about 0.8 ms, and it sends 0.1 KB back.

## Live pages

A page that is open updates by itself when something it shows is changed on another page or device. The server only tells it to look; the page then fetches its data if that differs, and redraws the rows that changed. What someone is typing stays, except in a field that saves as they type, where the newest save shows.

The data a page is started with is emptied from the document once it has been read, so that it isn't left there after a sign-out. What the page draws changes when the page next asks the server: a live page in sight does so at once.

By default every page hears of every save. In an app with many users, have each page name what it shows, and it hears of nothing else:

```blood
visit.watch("list ${id}")     // while loading a page
visit.changed("list ${id}")   // in a server function or a route, for what isn't on the page itself
visit.unchanged()             // in a server function that only reads
```

For data that something else writes, such as a dashboard's numbers, set `tick_ms` in the `Settings` and answer the names that changed from `tick`.

## API routes

`route` in the app's `Backend` answers any address with data instead of a page: a webhook, a download, an API for other programs.

```blood
fn route(mut visit: vein.Visit, at: str, req: http.Request) -> Option<http.Response> fails { vein.Failed } {
    match at {
        "GET /todos.csv" => .Some(csv(rows()?))
        "POST /api/todos" => .Some(add(req, mut visit)?)
        _ => .None
    }
}
```

The app checks who is asking. Another website can make a visitor's browser open any address and send a simple form, so a `GET` should change nothing, and any other route that does needs a signature, a key, or at least a JSON content type. A request can carry up to 1 MB.

## Sockets for other programs

A page needs no socket to stay live. Another program, such as an AI agent that waits for messages, can hold a WebSocket open once `sockets` is on in the `Settings`. The app's `Backend` decides who gets in and what they hear:

- `connect` lets a program in or refuses it, by a key in a header, and names what it watches with `visit.watch`. It also says whose connection it is, and how many of those there may be.
- `news` says what to send it, at first and each time something it watches has changed.
- `heard` takes what it sends and answers.

Vein does the rest: it keeps up to 1000 connections and answers 503 to a handshake it has no room for, under the app's limit or that one, asks quiet ones whether they are still there, drops those that don't read, and refuses browsers from other websites. A program can send up to 64 KB of text at a time, in one piece, and hears of a change within a twentieth of a second.

In this one, a program with the key is sent each message as it is added, and what it sends becomes a message. `Messages` and `KEY` are the app's own:

```blood
layer App(): vein.server.Backend needs { Messages } {
    // `page` and the rest of the app's `Backend` go here too.

    fn connect(mut visit: vein.Visit) -> Option<vein.server.Welcome> fails { vein.Failed } {
        if visit.path != "/agent" || (visit.header("authorization") ?? "") != "Bearer $KEY" { return .None }
        visit.watch("messages")
        // `known` is how many messages it has been sent.
        .Some(vein.server.Welcome { known: "0" })
    }

    fn news(visit: vein.Visit, mut known: str) -> Option<Vec<str>> fails { vein.Failed } {
        let had = std.num.parse_u64(known) catch { _ => fail vein.Failed {} }
        let all = Messages.all()
        let out: Vec<str> = []
        for i in had..all.len() { out.push(all[i].clone()) }
        known = "${all.len()}"
        .Some(move out)
    }

    fn heard(mut visit: vein.Visit, mut known: str, text: str) -> Option<Vec<str>> fails { vein.Failed } {
        Messages.add(text)
        visit.changed("messages")
        .Some([])
    }
}
```

## Layouts, loading and errors

- **A shared layout** is an ordinary function that takes the page's HTML and wraps it.
- **The document** around every page is `document` in the app's `Backend`. Write one to add an icon, fonts or scripts. A page can also add to its own `<head>`, such as what a shared link shows.
- **While a page loads**, `page.going` in `draw` holds the address it is for. The todo example shows a bar with it. To have a field take nothing meanwhile, make it `readonly` or `disabled` while `page.going` holds one.
- **What is typed while a page loads** is for that page, and the app of the page left hears none of it. See below.
- **When there is no page**, or it fails, `problem` in the `Backend` draws what the visitor sees. It can draw it with `vein.server.drawn`, so that it runs in the browser like any page. Such a page is loaded once and stays: one for a missing address turns into the real page if that comes to be, and one for a failure waits for the visitor to load it again.

An app that writes none of these gets plain ones. [`examples/todoserver/server.blood`](examples/todoserver/server.blood) has all of them.

### Typing while a page loads

A visitor who presses a link, or goes back, may type before the next page is there. The field they type in is emptied at the first letter and shows what they type. When the page comes, that is written into the field that stands in the same place: the one with the same key (`vein.key`), or else the same `name`, or else the same label (`aria-label`, `<label>`, `aria-labelledby` or `placeholder`). It gets the focus, and the app hears it as typing. What stood in the old field before is not carried along.

- **Enter**, in a field of one line or one with `@keydown.enter`, is pressed again on the next page, so the message is sent once, from there. A field that holds something already on that page is not sent: the text goes after what is there, for the visitor to see and send.
- **A second link** before the first page is there: the text goes to the last page asked for, and what Enter was pressed on stays unsent in the field.
- **A page without such a field** gets none of it. The text stays with the page it was typed on, and is in its field when the visitor goes back there, until they load the site anew.
- **A page that doesn't load** is not shown by the browser's own error page while there is something typed: the old page stays, with the text after what its field had.
- **A field in focus when a link is pressed** keeps the focus, where there is a mouse or trackpad, and so does the field that takes its place, instead of the title. On a touch screen the visitor taps the field.
- **Typing that goes to an address**, as a search box with `ev.visit` in `@input`, is not held: the field stays as it is, each letter reaches the app, the last address wins, and what was typed stays though the page was drawn with less.
- **An input method's word** that is still being put together is finished before the next page is drawn. This is the one case where a page waits.

A key pressed while no field has the focus, and none had it when the link was pressed, does what it always did.

## When the app has a mistake

### What the command catches before the app runs

`vein dev`, `vein build` and `vein test` read your templates first, and refuse these with the file, line and column, and what to write. In dev mode it shows at the bottom of the page, and the last working version stays.

| Written | What is wrong |
|---|---|
| `@click="${Msg.Up}"` | An event takes its hole without quotes, and with nothing around the `=` |
| `@clik=${Msg.Up}`, `@dblclick=${Msg.Up}` | Vein has no such event. It names the nearest one where there is one, and lists those it has: `@click`, `@input`, `@change`, `@submit`, `@blur`, `@reorder`, `@keydown`, `@keydown.enter`, `@keydown.escape`, `@dismiss` |
| `@click=${m.count}` | An event takes a message, not a number, text, a bool or HTML |
| `onclick=${Msg.Up}`, `<p>${Msg.Up}</p>` | A message goes only after an event |

It reads the source and not the compiler's types. A value's type is known to it where it is written out: a literal, a comparison or a sum, `.len()` and the like, and a parameter of the function (`m.count`, `p.label`). A number in a variable of its own (`let n = m.count`) or from your own function gets past it: the page draws, and a press only says in the browser's console that there is no such message. An app built without the `vein` command is not read at all. There the server stops at the first page with a wrong or quoted event, and prints which before it does.

A value of a wrong type in any other hole is the compiler's to refuse, and it names the line where the `vein"""` begins. The command adds the hole's own line where it can tell the type as above.

### Traps

Reading past the end of a list, a number below zero or a failed `assert` is a trap, and in Blood 0.0.25 a trap ends the whole program: it can't be caught for one request.

**In the browser** `bridge.js` starts the page's program again, as it was before the message that failed, and draws the page from it: what is typed stays, and the next press works. That message is not saved and asks the server nothing; saves already waiting are sent as usual. The console names the kind of mistake, and whether the page was starting, drawing or running a message, by its name. In `vein dev` it shows at the bottom of the page too, with the file and the line the function begins on (Blood 0.0.25 keeps no line numbers in WebAssembly). If starting again fails too, or three mistakes come within ten seconds, the page shows "This page has stopped. Load it again." with a button that does. An app writes its own with `mount(root, wasm, { ..., stopped: 'the line', again: 'the button' })`.

**On the server** `serve` runs your program twice. One process has your app in it, listens on the port and answers your visitors. The other only watches it, and starts it again when it stops, within a quarter of a second.

**What is cut off** is everything that was being answered at that moment, for every visitor and not only the one who met the mistake:

- A page being loaded doesn't arrive, and the browser says so, or one that hasn't got all its files doesn't start. Loading it again brings it. There is no error page for a trap.
- A save or a server function fails, and the app is told, as for any that fails. The page doesn't send it again, and if the browser does so by itself, it is refused. It may have run before the app stopped.
- A link in an open page, and a load of a page's data, are asked again by themselves. A link that the app stops at twice is left to the browser, which shows that it can't be had.
- A program on a socket is cut off and has to connect again, and so is a file that was on its way.
- A form or a webhook that the app answers in `route` carries no mark of its own: a browser may send one that was cut off again.

**What carries on:** an open page stays as it is, with what is typed in it, and is live again within seconds. A page that stops the app just by being open asks ever more rarely. What went wrong, and where, is printed each time.

An app that stops three times in a row by itself, just after it was started, is not started again. By itself means at its start, in `tick`, or before anything was asked of it since it was started. Whatever runs it sees that it has ended. A mistake that a visitor or a program led to never counts, however often.

A failed SQL statement is not a trap. [`vein.server.SqlReasons`](#a-database) prints why it failed.

A page whose saved state can't be read back, such as a number below zero where the model has a `u64`, says in the browser's console which item didn't fit. It says the page and the app are different versions only when their fields differ.

What it doesn't protect from:

- **What the app keeps in memory is gone.** What is in the database is kept, and a transaction that was cut off leaves nothing behind.
- **A request that loops or waits for ever** still holds up every visitor. So does one that asks the app's own address for something.
- **A mistake anyone can reach** can be reached again and again, and each time everyone is cut off.
- **`main` runs in both processes**, and again at every restart. What it does before `serve` has to bear that, as a migration does.

**What it costs.** No request passes through the watching process. Requests a second, with the app's process alone beside the two:

| Processors | Connections | hello | one read | one write |
|---|---|---|---|---|
| 1 | 1 | 3129 of 3639 (86%) | 2900 of 2750 (105%) | 2085 of 2074 (101%) |
| 1 | 16 | 6488 of 6872 (94%) | 4308 of 4657 (93%) | 2900 of 3011 (96%) |
| 1 | 64 | 6775 of 6647 (102%) | 4210 of 4438 (95%) | 2664 of 2941 (91%) |
| 2 | 1 | 3337 of 3290 (101%) | 2657 of 2656 (100%) | 2025 of 2249 (90%) |
| 2 | 16 | 7094 of 6769 (105%) | 4298 of 4291 (100%) | 2887 of 3082 (94%) |
| 2 | 64 | 6870 of 7013 (98%) | 4143 of 4225 (98%) | 2867 of 2777 (103%) |

The middle one of 6 rounds, on a virtual x86-64 Linux machine with 2 CPUs and 3 GB where system calls are slow, so compare the figures with each other and not their size. The two are the same code answering, so what differs between them is mostly chance. `bun test/bench.mjs` measures it. More than 2 processors haven't been tried.

## Where it listens

The app's `main` says how to reach it:

```blood
vein.server.serve(vein.server.Settings { listen: "0.0.0.0:3000", files: "files", sites: ["https://todo.example.com"] })
```

- `listen`: a port alone (`3000`) is for this machine only. `0.0.0.0:3000` lets in every machine that can reach this one, over IPv4. A port that is still in use is waited for, two seconds at most, so an app stopped and started again at once comes up.
- `sites`: the addresses visitors use. The server answers 421 to any other name but `localhost`, so another website can't pose as this one. It doesn't keep anyone out: that is for the app or a firewall. On an `https` site, cookies are marked secure.

Vein doesn't do HTTPS itself. Put a proxy or a host that does in front, and have it pass on the `Host` header (`proxy_set_header Host $host;` in nginx). Without that, every visitor looks local and cookies aren't marked secure.

## Run it

You need [Blood 0.0.25](https://github.com/anomalyco/blood/releases/tag/v0.0.25), [Bun](https://bun.sh), Git, and a C compiler that can target WebAssembly. On Linux your distribution's clang with lld is enough (`sudo apt install clang lld`). Apple's can't, so on a Mac unpack [wasi-sdk](https://github.com/WebAssembly/wasi-sdk/releases) and set `WASI_SDK` to its folder. The `vein` command says which of these is missing.

### An app of your own

```sh
bunx github:Zabaca/vein new my-app
cd my-app
bun install
bun run dev
```

Then open http://127.0.0.1:3000. You have a page in `app/`, its server in `server/`, its styles and start script in `web/`, and a browser test in `test/`. No clone of Vein is needed.

`bun run test` builds the app and runs that test in a browser. It needs one, once: `bunx playwright install chromium` (on Linux add `--with-deps`), or set `CHROMIUM` to a Chromium you have.

| Command | What it does |
|---|---|
| `bun run dev` (`vein dev`) | Runs the app and rebuilds it as you edit. `--port` and `--db` change the port (3000) and the database file (`dev.db`) |
| `bun run build` (`vein build`) | Writes the server, the page's WebAssembly and the browser's files into `dist/`, then prints how to run it. It also makes Brotli and gzip copies of those files, which the server sends to browsers that take them |
| `bun run test` (`vein test`) | Builds the app into `test-out/` and runs the browser tests in `test/`. `--only "<words>"` picks tests by name. [See below](#test-it) |

Dev mode shows a change when you save the file: styles in place, code after a build that takes a few seconds. A mistake appears at the bottom of the page while the last working version keeps running.

The app names Vein at one commit, in `package.json` for the command and in each `package.blood` for the Blood packages. To move to a newer Vein, change the commit in all of them and run `bun install`. If the command and the packages differ, the command stops and says so. `bridge.js`, the browser's half of Vein, is always the command's own: a file of that name in `web/` is not used.

#### Test it

The starter's test presses the button on one page and waits to see it on a second visitor's:

```js
import { test } from 'vein/test'

test('a press on one page shows on a second visitor’s page', async ({ visit }) => {
  const one = await visit('/'),
    two = await visit('/')
  await one.click('button')
  await two.see('text=Pressed 1 times')
})
```

A check can wait for the page to get there, written as in Playwright:

```js
import { expect, test } from 'vein/test'

test('the button counts a press', async ({ visit }) => {
  const page = await visit('/')
  await page.click('button')
  await expect(page.locator('button')).toHaveText('Pressed 1 times')
})
```

To run one test, or a few, give words from their names. It says how many it left out, and fails if no name has them:

```sh
bun run test --only "counts a press"
```

- Each test has a server of its own, on a free port, with a database that starts empty. It is stopped when the test ends.
- `visit(path)` is a new visitor, with cookies of its own, on that page once the page has been taken over by the app. It is a [Playwright page](https://playwright.dev/docs/api/class-page).
- `page.see(selector)` waits for something to appear.
- `url` is where the server is, for `fetch`.
- `expect` is Bun's. Given a [locator](https://playwright.dev/docs/locators) it also has `toBeVisible`, `toBeHidden`, `toHaveText`, `toContainText`, `toHaveValue`, `toHaveCount` and `toBeFocused`, and given a page `toHaveURL` (which takes a path too) and `toHaveTitle`. Each takes `.not`, waits 5 seconds unless given another `{ timeout }` in milliseconds, and when it fails says what was there instead. `timeout` is the one option of Playwright's they take.
- `test.only` runs that test alone. Bun refuses it where `CI` is set, so that none is left in by mistake.
- A mistake in the page's script fails the test, and what the server printed is shown with a failure.

The helper is Vein's own, so moving to a newer Vein moves it too. An app made before it had this command takes `"test": "vein test"` among the scripts in its `package.json`, a `test/` folder, and `test-out/` in its `.gitignore`.

#### A database

The starter keeps its count in SQLite ([Blood's `sql`](https://github.com/anomalyco/blood/tree/v0.0.25/pkg/sql)). Put `vein.server.SqlReasons()` after the database where `main` provides it, as the starter does:

```blood
provide { sql.sqlite.Open(args[1], .{}), vein.server.SqlReasons(), vein.server.Uploads.None } { ... }
```

A statement that fails is then printed by the server with why, such as `sql failed: Error.UniqueViolation: INSERT INTO items(title) VALUES(?)`, also when the app answers its visitor only `vein.Failed`. The values are left out, and the visitor is sent none of it. It sees the statements that fail, not a result that can't be read into the type asked for.

#### An app made with an older Vein

**An app without a database, made before `SqlReasons`,** has to let `vein.server` use Blood's `sql`, or its packages can't be locked (`authority approval required`). In `workspace.blood`, add this line to `grants`:

```
Grant { via: ["vein.server", "sql"], caps: [.Clock] }
```

An app whose `server/package.blood` already names `sql` needs nothing here.

**An app made before the server restarted itself** ([see above](#when-the-app-has-a-mistake)) has to grant `vein.server` two more things, `.Env` and `.Stdio`, or its build stops with `rejected service_wiring`. In `server/package.blood`, give the line that names `vein.server` this list, and keep the rest of the line:

```
caps: [.Clock, .Env, .Fs, .Net, .Process, .Random, .Scheduler, .Stdio]
```

Then lock the packages anew, in the app's folder. A build alone doesn't notice that the list has changed:

```sh
blood pkg lock
```

For this change the page's `package.blood` and `workspace.blood` stay as they are.

An app laid out otherwise names its parts: `vein dev PAGE SERVER WEB` and `vein build PAGE SERVER WEB`, with the two package names and the folder of browser files.

### This repository

```sh
bun install
blood pkg fetch
bun run dev
```

| Command | What it does |
|---|---|
| `bun run dev` | Runs the todo example and rebuilds it as you edit |
| `bun run build` | Builds the todo example into `dist/` |
| `bun run test` | Runs every browser check; first run `bunx playwright install chromium` |
| `blood test pkg/vein pkg/vein/server examples/todo examples/todoserver examples/counter test/probe/page` | Runs the Blood tests |

A build takes about 2.5 GiB when both halves compile together, so on a machine with less than 4 GiB they take turns. `bun test/run.mjs` takes `SKIP=dev.mjs` to leave a check out, and `CHROMIUM` to use a browser you already have.

However a browser check ends, the servers and browsers it started are stopped, unless it is killed with `KILL`. One whose port is already taken says so, names the port, and does not begin.

It runs on an Apple silicon Mac and on x86-64 Linux, where [GitHub checks every push to main](.github/workflows/check.yml).

## What's where

| Folder | Holds |
|---|---|
| `pkg/vein` | Templates, messages, server functions |
| `pkg/vein/server` | Draws pages and answers the browser |
| `web/bridge.js` | Vein's JavaScript: patches the page. An app adds a few lines to start it, as in `examples/web/start.js` |
| `examples/counter` | The smallest app, browser only; `test/counter.mjs` shows the page that loads it |
| `examples/todo`, `examples/todoserver` | Pages, SQLite, drag to reorder, server functions |
| `tools` | The `vein` command, what `vein/test` is, and in `tools/template` the app `vein new` makes |
| `test` | Browser checks, and the same app in React to compare timings |

## Limits

- A list redraws only the rows that changed if it uses `page.each`. Any other part of the page is redrawn on every change.
- Everyone who opens the todo example shares one list.
- After a save the server still reads the page's data to check that the browser has it right. If another device changed something, all of it is sent again, not only what differs, to every open page that shows it.
- The page can't send a component a message, or give one content with more than one slot.
- Live pages are for one server process: a second one wouldn't hear of the first one's changes.
- If the server can't be reached, opening or reloading a page leads to the browser's own error page. Only links followed in an open page wait for it.
- A mistake in the app's code restarts the app, and cuts off what it was answering: [see above](#when-the-app-has-a-mistake).

## License

[MIT](LICENSE)
