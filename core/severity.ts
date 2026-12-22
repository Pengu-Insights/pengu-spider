/**
 * How serious each finding is. One table, so it can be read and argued with in one place.
 *
 * Type says what kind of finding it is:
 *   Issue        something is broken, or search engines receive an invalid or contradictory instruction
 *   Warning      can be deliberate, but it keeps pages out of search or weakens them when it is not
 *   Opportunity  works as it is and could work better
 *
 * Priority says what happens if nobody looks at it:
 *   High    pages cannot be reached, indexed or understood, or visitors are at risk
 *   Medium  pages compete with each other, or lose signals or speed
 *   Low     hygiene
 *
 * A filter that is not listed here only describes the site (for example "Contains Canonical") and is never an issue.
 */
export type IssueType = "Issue" | "Warning" | "Opportunity";
export type Priority = "High" | "Medium" | "Low";
export interface Severity { type: IssueType; priority: Priority }

const TABLE: Record<IssueType, Record<Priority, string>> = {
  Issue: {
    High: `
      security.http_urls security.form_url_insecure security.form_on_http
      response_codes.internal.no_response response_codes.internal.redirect_loop response_codes.internal.client_error_4xx_
      response_codes.internal.server_error_5xx_ response_codes.internal.bot_challenge_page
      page_titles.missing page_titles.outside_head content.soft_404 content.lorem_ipsum
      canonicals.multiple_conflicting canonicals.non_indexable canonicals.outside_head directives.outside_head
      hreflang.non_200 hreflang.missing_return hreflang.noindex_return hreflang.incorrect_codes hreflang.outside_head
      javascript.noindex_only_original javascript.canonical_mismatch structured_data.parse_errors mobile.viewport_not_set
      validation.invalid_head_elements validation.body_before_html validation.html_over_2mb`,
    Medium: `
      security.mixed_content response_codes.internal.redirect_chain response_codes.external.client_error_4xx_
      page_titles.multiple meta_description.outside_head images.missing_alt_attribute
      canonicals.invalid_attribute canonicals.fragment pagination.not_in_anchor pagination.non_200
      hreflang.inconsistent_return hreflang.non_canonical_return hreflang.multiple_entries hreflang.not_using_canonical
      javascript.nofollow_only_original links.localhost sitemaps.non_indexable validation.head_not_first
      validation.multiple_head validation.multiple_body`,
    Low: `
      meta_description.multiple pagination.loop links.empty_anchor_tags social.non_200_og_image social.relative_og_image
      social.non_200_x_image social.relative_x_image`,
  },
  Warning: {
    High: `
      content.exact_duplicates content.js_shell directives.noindex directives.none links.uncrawlable`,
    Medium: `
      security.bad_content_type response_codes.internal.blocked_by_robots_txt response_codes.internal.blocked_resource
      response_codes.internal.redirection_javascript_ response_codes.internal.redirection_meta_refresh_
      response_codes.internal.redirection_http_refresh_ response_codes.external.no_response
      url.parameter_variants url.repetitive_path url.internal_search url.ga_tracking_parameters
      page_titles.duplicate h1.missing content.near_duplicates
      canonicals.canonicalised canonicals.unlinked pagination.unlinked pagination.non_indexable
      directives.nofollow directives.nosnippet directives.unavailable_after hreflang.unlinked
      javascript.blocked_resources javascript.contains_js_links javascript.contains_js_content
      javascript.canonical_only_rendered javascript.title_only_rendered javascript.h1_only_rendered javascript.js_errors
      javascript.render_failed links.no_internal_outlinks links.internal_nofollow_outlinks links.nofollow_inlinks_only
      links.non_indexable_inlinks_only sitemaps.not_in sitemaps.orphan validation.missing_head validation.missing_body
      validation.resource_over_2mb`,
    Low: `
      security.server_version response_codes.external.blocked_resource response_codes.external.server_error_5xx_
      url.uppercase url.multiple_slashes url.contains_space url.broken_bookmark images.missing_alt_text
      canonicals.missing canonicals.multiple pagination.multiple pagination.sequence_error
      directives.noimageindex directives.notranslate directives.refresh
      hreflang.missing_self hreflang.self_only hreflang.lang_mismatch
      javascript.title_updated javascript.description_only_rendered javascript.description_updated javascript.h1_updated
      javascript.ajax_urls javascript.ajax_meta_fragment javascript.chrome_issues javascript.js_warnings
      links.high_external_outlinks links.high_internal_outlinks links.follow_and_nofollow_inlinks
      social.non_canonical_og_url social.og_outside_head social.x_outside_head sitemaps.multiple mobile.alternate_link`,
  },
  Opportunity: {
    High: "",
    Medium: `
      delivery.uncompressed_text page_titles.over_px meta_description.missing content.low_content images.over_kb
      images.missing_size_attributes links.high_crawl_depth links.no_anchor_text`,
    Low: `
      security.unsafe_cross_origin security.protocol_relative security.missing_strict-transport-security
      security.missing_content-security-policy security.missing_x-content-type-options security.missing_x-frame-options
      security.missing_referrer-policy delivery.short_cache_static delivery.legacy_image_format
      response_codes.internal.redirection_3xx_ url.non_ascii_characters url.underscores url.parameters
      url.over_115_characters page_titles.over_chars page_titles.below_chars page_titles.below_px page_titles.same_as_h1
      meta_description.duplicate meta_description.over_chars meta_description.below_chars meta_description.over_px
      meta_description.below_px h1.duplicate h1.over_chars h1.multiple h1.alt_text h1.non_sequential
      h2.missing h2.duplicate h2.over_chars h2.non_sequential
      content.readability_difficult content.readability_very_difficult images.alt_over_chars canonicals.relative
      directives.noodp directives.noydir hreflang.missing_x_default links.non_descriptive_anchor structured_data.missing
      social.missing_og social.incomplete_og social.dup_og_title social.dup_og_description social.multiple_og
      social.missing_x social.incomplete_x social.dup_x_title social.dup_x_description social.multiple_x
      social.x_using_property`,
  },
};

export const SEVERITY: ReadonlyMap<string, Severity> = new Map(
  (Object.keys(TABLE) as IssueType[]).flatMap((type) => (Object.keys(TABLE[type]) as Priority[]).flatMap((priority) =>
    TABLE[type][priority].split(/\s+/).filter(Boolean).map((id): [string, Severity] => [id, { type, priority }]))),
);
