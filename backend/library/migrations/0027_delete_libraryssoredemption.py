from django.db import migrations


class Migration(migrations.Migration):
    dependencies = [("library", "0026_libraryssoredemption")]

    operations = [
        migrations.DeleteModel(name="LibrarySSORedemption"),
    ]
