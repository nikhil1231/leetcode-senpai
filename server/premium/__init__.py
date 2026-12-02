"""A local judge for LeetCode Premium problems, which LeetCode's judge refuses without a subscription. Python only.

The first time a Premium problem is opened, `generate` has a model write a reference solution, a brute force and a case
generator, and proves them by running (examples reproduced, brute force agreeing on every small case); `judge` runs the
editor's Run and Submit in the Python sandbox against them; `spec` is the pure part; `api` is the HTTP surface and the
hooks main.py calls. Set LEETCODE_PREMIUM=1 to send Premium problems back to LeetCode.
"""
