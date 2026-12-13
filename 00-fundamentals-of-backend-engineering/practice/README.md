# Can I write it with the notes shut?

I run these from the course root with Node 24. The first command creates `practice/mine.js` once. Git ignores my attempts. The starter throws on purpose. I pick one function, predict its smallest failing input and work on it until both checks pass.

```bash
node practice/check.js --start
node --test-name-pattern=bytes practice/check.js
node --test-name-pattern=counts practice/check.js
node --test-name-pattern=retry practice/check.js
node practice/check.js
```

I can run [the six checks](check.js) against [the worked answers](reference.js) with `node practice/check.js --reference`. That leaves my attempt alone.

## 1. Where does one request end?

I implement `takeHead(bytes)` for bodyless HTTP/1.1 requests. I get accumulated bytes as a Node `Buffer`. I return `null` while the first `\r\n\r\n` is incomplete. Otherwise I return `{ head, rest }`. Both values are Buffers. The delimiter belongs to neither. I keep all bytes after the **first** delimiter and leave the input unchanged.

```text
first arrival    GET /health HTTP/1.1\r\nHost: localhost\r\n\r
next arrival     \nGET /books HTTP/1.1\r\nHo
                  ↑
                  my previous three bytes suddenly matter
```

<details><summary>I'm stuck on the last byte</summary>

I concatenate the arrivals before I call the function again. I look up the first delimiter with `Buffer.indexOf`. When it returns -1 I need more input. Otherwise the remainder starts four bytes past the match. The first byte of the next request is G. For requests with bodies the bytes after the delimiter might still belong to the current request.

</details>

I find the corresponding loop in [the Node server](../capstones/01-http-server/node/server.js) and the reader in [Go](../capstones/01-http-server/go/main.go). Where does each implementation store unread bytes?

## 2. Who has the wrong count?

I implement `mismatches(posts, stored)`. Each entry in `posts` is the integer author ID of one post. The `Map` called `stored` holds author ID → saved total. I return a numerically sorted array of distinct IDs with incorrect totals. Missing means zero on either side. I leave both inputs intact.

```js
mismatches([3, 2, 3, 3], new Map([[2, 2], [3, 2]]))  // [2, 3]
mismatches([], new Map([[7, 0], [12, 1]]))           // [12]
```

<details><summary>I keep missing the author who lost their last post</summary>

If I only walk the current posts I never see author 12. I tally the posts independently, then compare the union of keys. In [the SQL check](../code/08-postgres-count/check.sql) I find the join that does the same job.

</details>

I add a test with equal global totals and three wrong groups. I explain why one pass over the union catches all three.

## 3. One more try?

I implement `retry({ method, status, attempts, maxRetries, unusedOrigins })`. I return a boolean using the [course proxy's policy](../capstones/02-reverse-proxy/README.md) for complete upstream responses before anything has been sent to the client. I assume uppercase methods, numeric statuses and sensible integer counts. Network errors, streaming bodies and deadlines are outside this exercise.

- Only `GET`, `HEAD` or `OPTIONS` qualify here.
- The response must be `502`, `503` or `504`.
- I need an eligible origin I haven't tried and a remaining retry.
- `attempts` includes the first call. `maxRetries` counts extra attempts.

<details><summary>I am off by one</summary>

With two retries my maximum is three calls. After call two I have used one retry. Even with budget left, if I have already tried both of my two origins I have nowhere else to send this request.

</details>

I trace one GET and one POST in [the real proxy tests](../capstones/02-reverse-proxy/test/proxy.test.js). I add an input where exactly one condition changes the answer and explain which duplicate side effect I worry about.

## Tomorrow

I pick the case I struggled with and write a new example before reopening my solution. If I can make a plausible wrong solution fail and explain exactly why it failed, I'm ready to work on the bigger implementation.
