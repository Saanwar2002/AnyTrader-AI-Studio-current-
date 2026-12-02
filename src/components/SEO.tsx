import React from 'react';
import { Helmet } from 'react-helmet-async';
import { getSafePublicImageUrl, safeJsonLdStringify } from '@/src/lib/publicProfileHelpers';

interface SEOProps {
  title?: string;
  description?: string;
  canonical?: string;
  ogType?: 'website' | 'article' | 'profile';
  ogImage?: string;
  structuredData?: object;
  noindex?: boolean;
}

export function SEO({
  title = "AnyTrader | Place for every skill",
  description = "AnyTrader is the UK's leading marketplace for professional trades and community help. Post jobs, get AI estimates, and hire verified experts.",
  canonical,
  ogType = 'website',
  ogImage,
  structuredData,
  noindex = false,
}: SEOProps) {
  const siteName = "AnyTrader";
  const fullTitle = title.includes(siteName) ? title : `${title} | ${siteName}`;
  const origin =
    typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : "https://www.anytrader.co.uk";
  const safeCanonical = getSafePublicImageUrl(canonical);
  const resolvedOgImage = getSafePublicImageUrl(ogImage) || `${origin}/app-icon.jpg`;
  const robotsContent = noindex ? "noindex, nofollow" : "index, follow";

  const defaultOrgStructuredData = {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: "AnyTrader",
    url: origin,
    logo: `${origin}/app-icon.jpg`,
    description,
    sameAs: [
      "https://twitter.com/anytrader",
      "https://facebook.com/anytrader",
    ],
  };

  return (
    <Helmet>
      {/* Basic Meta Tags */}
      <title>{fullTitle}</title>
      <meta name="description" content={description} />
      {safeCanonical && <link rel="canonical" href={safeCanonical} />}

      {/* Open Graph / Facebook */}
      <meta property="og:type" content={ogType} />
      <meta property="og:title" content={fullTitle} />
      <meta property="og:description" content={description} />
      {safeCanonical && <meta property="og:url" content={safeCanonical} />}
      <meta property="og:image" content={resolvedOgImage} />
      <meta property="og:site_name" content={siteName} />

      {/* Twitter */}
      <meta name="twitter:card" content="summary_large_image" />
      <meta name="twitter:title" content={fullTitle} />
      <meta name="twitter:description" content={description} />
      <meta name="twitter:image" content={resolvedOgImage} />

      {/* Search Engine Directives */}
      <meta name="robots" content={robotsContent} />
      <meta name="googlebot" content={robotsContent} />

      {/* Structured Data (XSS-safe JSON-LD) */}
      <script type="application/ld+json">
        {safeJsonLdStringify(structuredData || defaultOrgStructuredData)}
      </script>
    </Helmet>
  );
}
