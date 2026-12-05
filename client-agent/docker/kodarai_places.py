"""Optional official Places API via the private, budget-enforcing agent bridge."""
import os
from urllib.parse import urlencode
from searx.result_types import EngineResults
categories = ["general"]
paging = False
# This engine has a fixed loopback destination. Keep HTTPS-only networking for every other engine.
network = {"enable_http": True, "max_redirects": 0, "proxies": {}}
about = {"website": "https://developers.google.com/maps/documentation/places/web-service", "use_official_api": True, "require_api_key": False, "results": "JSON"}
def request(query, params):
    params["url"] = "http://127.0.0.1:" + os.environ.get("PORT", "4310") + "/internal/search/places?" + urlencode({"q": query})
    params["headers"]["X-Internal-Search-Token"] = os.environ["INTERNAL_SEARCH_TOKEN"]
    return params
def response(resp):
    results = EngineResults()
    for item in resp.json().get("results", []):
        results.add(results.types.MainResult(url=item["url"], title=item["title"], content=item.get("content", "")))
    return results
