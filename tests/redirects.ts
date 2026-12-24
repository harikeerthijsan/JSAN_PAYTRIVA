import assert from "node:assert/strict";

// A page behind a loading screen has already started streaming with status 200 when it calls
// redirect(), so Next.js sends the redirect inside the page instead of as a 307.
export async function assertRedirects(response: Response, to: string) {
  if (response.status === 307) {
    assert.equal(new URL(response.headers.get("location") ?? "", response.url).pathname, to);
    return;
  }
  assert.equal(response.status, 200);
  assert.match(await response.text(), new RegExp(`NEXT_REDIRECT;[a-z]+;${to};307`));
}
