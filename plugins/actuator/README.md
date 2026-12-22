# Workbench Actuator

Look into a running Spring Boot app from the sidebar. **Add App…** and give its Actuator address, such as `http://localhost:8080/actuator`.

- **Health**, with every component and its details.
- **Endpoints:** click one to open its controller method, when the source is in the open folder.
- **Log levels:** set `DEBUG` on a package while the app runs. **Put Back Changed Log Levels** undoes every change you made here.
- **Environment:** every property with where it came from, and which ones are overridden.

The app has to expose these:

```properties
management.endpoints.web.exposure.include=health,env,mappings,loggers
```

If Actuator needs a sign-in, right-click the app → **Set Sign-in…**. It is kept in VS Code's secret storage and sent only to that address.
