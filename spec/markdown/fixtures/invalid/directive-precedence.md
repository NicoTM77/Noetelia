::cite{id=0190a8c4-5e2b-7c3d-8a1f-c17000000003 kind=paraphrase src="noetelia:source/0190a8c4-5e2b-7c3d-8a1f-50c000000001" foo=1}

::image{media=nope}

::image{media=nope size=big}

::image{size=big media=nope}

A.:cite{id=bad kind=quote src="noetelia:source/x"}

B.:cite{id=0190a8c4-5e2b-7c3d-8a1f-c17000000001 kind=quote src="noetelia:source/x"}

C.:cite{id=0190a8c4-5e2b-7c3d-8a1f-c17000000002 kind=quote src="noetelia:source/0190a8c4-5e2b-7c3d-8a1f-50c000000001" src="noetelia:source/0190a8c4-5e2b-7c3d-8a1f-50c000000002"}

::image{media=0190a8c4-5e2b-7c3d-8a1f-ed1000000001 alt="x" decorative media=0190a8c4-5e2b-7c3d-8a1f-ed1000000002}

::video{media=0190a8c4-5e2b-7c3d-8a1f-ed1000000001 url="https://www.youtube-nocookie.com/embed/x"}

::audio{media=bad title=""}

:claim{id=bad}

:claim[a <b> c]{id=0190a8c4-5e2b-7c3d-8a1f-c1a000000001 color=red}

:foo[x <i>]

:claim[a]{id=0190a8c4-5e2b-7c3d-8a1f-c1a000000002 color=red} and :claim[b]{id=0190a8c4-5e2b-7c3d-8a1f-c1a000000002}

:claim[outer [link :claim[inner]{id=0190a8c4-5e2b-7c3d-8a1f-c1a000000004}](https://example.org)]{id=0190a8c4-5e2b-7c3d-8a1f-c1a000000003}

::claim{id=bad}

Text :foo[x

::video{}

::video{url="http://example.org/v" title="T"}

:claim[f]{id}

:::callout{kind=danger}
Body.
