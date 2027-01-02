/**
 * Who counts, in any dates: a person, or a visit, is counted when a page was opened in them.
 *
 * Every count of people or visits uses this one rule: the totals, the chart, each row of a list, the map, the
 * people behind a row. So "France 1" always opens on that one French visit, and the map shows everyone in "4
 * visitors".
 *
 * Other rows in the dates belong to a visit without making one: time on a page that was opened before them (a
 * tab left open overnight), the goodbye when a tab left open is finally closed, a payment that came by
 * webhook. Counting those as people made visits with no page in them: counted in the totals, missing from
 * every list.
 */
export const OPENED_PAGE = "type = 'pageview'";
