// Task 18.1: swagger-ui-dist ships no types. Only the bundle the API documentation pages load is declared.
declare module 'swagger-ui-dist/swagger-ui-es-bundle.js' {
  const SwaggerUIBundle: (options: Record<string, unknown>) => unknown;
  export default SwaggerUIBundle;
}
