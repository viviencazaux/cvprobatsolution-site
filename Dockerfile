FROM nginx:1.27-alpine

COPY docker/nginx-site.conf /etc/nginx/conf.d/default.conf
COPY index.html /usr/share/nginx/html/index.html
COPY mentions-legales.html /usr/share/nginx/html/mentions-legales.html
COPY politique-confidentialite.html /usr/share/nginx/html/politique-confidentialite.html
COPY styles.css /usr/share/nginx/html/styles.css
COPY script.js /usr/share/nginx/html/script.js
COPY animations.js /usr/share/nginx/html/animations.js
COPY legal-config.js /usr/share/nginx/html/legal-config.js
COPY robots.txt /usr/share/nginx/html/robots.txt
COPY sitemap.xml /usr/share/nginx/html/sitemap.xml
COPY assets /usr/share/nginx/html/assets

# Un checkout avec umask 077 ne doit pas rendre les fichiers publics illisibles pour Nginx.
RUN chmod -R a+rX /usr/share/nginx/html

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -Y off -q --spider http://127.0.0.1/health http://127.0.0.1/ || exit 1
