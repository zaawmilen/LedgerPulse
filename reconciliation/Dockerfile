# Builds and tests in a container, so no local Java or Maven is needed.
FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /app
COPY pom.xml .
COPY src ./src
RUN mvn -B -q package

FROM eclipse-temurin:21-jre
COPY --from=build /app/target/reconciliation.jar /app.jar
ENTRYPOINT ["java", "-jar", "/app.jar"]
