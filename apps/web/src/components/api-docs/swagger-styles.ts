// Task 18.1: Swagger UI's styles, loaded together with its script and only when the view mounts, so no other page's CSS
// grows (the budget in e2e/public-site-quality.spec.ts).
import 'swagger-ui-dist/swagger-ui.css';
import './swagger-view.css';

export const swaggerStylesLoaded = true;
