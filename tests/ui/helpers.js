// Remove every saved view so each test starts from an empty hub.
async function clearViews(request) {
  const res = await request.get('/api/views');
  for (const v of await res.json()) await request.delete(`/api/views/${v.id}`);
}

module.exports = { clearViews };
