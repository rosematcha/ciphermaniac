/**
 * Redirects the old /archetype/* addresses to /archetypes/*. A deck was once several pages
 * (/archetype/Foo/trends); it is one now, so anything after the name is dropped.
 * @param {{ request: Request }} context
 */
export async function onRequest(context) {
  const url = new URL(context.request.url);
  const [, , name] = url.pathname.split('/');
  // Changing the path in place keeps the query.
  url.pathname = name ? `/archetypes/${name}` : '/archetypes';
  return Response.redirect(url.toString(), 301);
}
