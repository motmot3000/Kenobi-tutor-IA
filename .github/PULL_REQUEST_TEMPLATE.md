**What changes for the learner (or the contributor)**


**How it was tested**
- [ ] `python3 scripts/build_browser.py --check`
- [ ] `PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p 'test_*.py'`
- [ ] `node --test tests/*.test.js`
- [ ] `for f in *.js browser/*.js account/*.js; do node --check "$f"; done`
- [ ] `python3 scripts/build_site.py --out /tmp/site` (a file of the page added, renamed or removed)
- [ ] Tried in a browser (which one, web or self-hosted version):

**Both versions**
- [ ] If server logic changed, the browser version changed the same way (and parity tests cover it), or this change
      does not concern the API.

**Screenshots** (interface changes)
