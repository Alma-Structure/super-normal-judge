export default {
  fetch(request) {
    const { pathname } = new URL(request.url);

    if (pathname !== '/api/judge') {
      return Response.json({ error: 'Not found' }, { status: 404 });
    }

    if (request.method !== 'POST') {
      return Response.json(
        { error: 'Method not allowed' },
        { status: 405, headers: { Allow: 'POST' } }
      );
    }

    return Response.json({ result: { score: 87 } });
  }
};
