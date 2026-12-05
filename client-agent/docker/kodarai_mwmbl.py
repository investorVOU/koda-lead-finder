"""Permitted anonymous Mwmbl v2 API, not scraped third-party SERPs."""
from urllib.parse import urlencode
from searx.result_types import EngineResults
categories = ["general"]
paging = False
about = {"website": "https://developer.mwmbl.org/", "use_official_api": True, "require_api_key": False, "results": "JSON"}
def request(query, params):
    params["url"] = "https://api.mwmbl.org/api/v2/search/?" + urlencode({"q": query})
    return params
def response(resp):
    results = EngineResults()
    for item in resp.json().get("results", [])[:20]:
        results.add(results.types.MainResult(url=item["url"], title=item.get("title", ""), content=item.get("content", "")))
    return results
